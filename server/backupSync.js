/**
 * Back the puzzle database up to the Pi after every change.
 *
 * A change schedules a sync DEBOUNCE_MS later (a burst of autosaves syncs
 * once); a change while one runs queues one more. A sync snapshots the
 * database consistently (`store.backupTo`: VACUUM INTO a scratch file) and
 * sends the snapshot to `target`:
 *   - an http(s) URL (the default, the Pi's LAN-only receiver
 *     deploy/pi/backup_receiver.py): PUT with its SHA-256; the receiver
 *     checks it is a sound SQLite database before it replaces the old copy.
 *     No ssh, so no Touch ID (the ssh key needs one per use since 2026-12-11);
 *   - `host:path`: rsync over ssh in BatchMode, its directory made once;
 *   - a local path: rsync (the tests).
 * Either way the far copy is never half written. While syncs fail, one is
 * retried every RETRY_MS, so the failure clears itself once the Pi is back.
 *
 * `status()` is what GET /api/sync answers (server/puzzleServer.js):
 *   { enabled, state: 'idle'|'pending'|'syncing'|'ok'|'failed', target,
 *     lastSuccessAt, lastFailureAt, error, failure }
 * `failure` counts failure EPISODES: it goes up when a sync fails after the
 * last one succeeded (or none ran), so the editor's dismissed warning comes
 * back only after a success and a new failure.
 */
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEBOUNCE_MS = 2000;
const RETRY_MS = 60000;
const CONNECT_TIMEOUT_S = 5;
const RUN_TIMEOUT_MS = 60000;

function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (!err) {
        resolve();
        return;
      }
      const output = `${stderr || ''}${stdout || ''}`.trim();
      const why = err.killed ? `timed out after ${timeoutMs / 1000} s` : output || err.message;
      reject(new Error(`${command} failed: ${why}`));
    });
  });
}

/** PUT `file` to `url`; rejects with the receiver's error on anything but 2xx. */
async function upload(file, url, timeoutMs) {
  const body = fs.readFileSync(file);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  let res;
  try {
    res = await fetch(url, {
      method: 'PUT',
      body,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Content-SHA256': sha },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const why =
      err.name === 'TimeoutError'
        ? `timed out after ${timeoutMs / 1000} s`
        : err.cause?.message || err.message;
    throw new Error(`upload failed: ${why}`);
  }
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).trim();
    throw new Error(`upload failed: HTTP ${res.status} ${text}`);
  }
}

const isUrl = (target) => /^https?:\/\//.test(target);

/** 'chugo@hugopi:resound/x.db' -> { host, file }; a local path -> { host: null, file }. */
function parseTarget(target) {
  const match = target.match(/^([^/:]+):(.*)$/);
  return match ? { host: match[1], file: match[2] } : { host: null, file: target };
}

/**
 * @param {object} options
 * @param {{ backupTo(file: string): void }} options.store
 * @param {string} options.target - an http(s) URL to PUT to, or an rsync
 *   destination (host:path, or a local path)
 * @param {string} options.scratchFile - where the snapshot is written first
 * @param {number} [options.debounceMs]
 * @param {number} [options.retryMs]
 */
function createBackupSync({
  store,
  target,
  scratchFile,
  debounceMs = DEBOUNCE_MS,
  retryMs = RETRY_MS,
}) {
  const { host, file } = isUrl(target) ? { host: null, file: null } : parseTarget(target);
  const ssh = ['ssh', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${CONNECT_TIMEOUT_S}`];
  let madeDir = false;
  let timer = null;
  let running = null; // the sync in flight
  let again = false; // a change arrived while it ran
  let stopped = false;
  const state = {
    enabled: true,
    state: 'idle',
    target,
    lastSuccessAt: null,
    lastFailureAt: null,
    error: null,
    failure: 0,
  };

  function arm(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      sync();
    }, ms);
    if (timer.unref) timer.unref();
  }

  async function copy() {
    store.backupTo(scratchFile);
    if (isUrl(target)) {
      await upload(scratchFile, target, RUN_TIMEOUT_MS);
      return;
    }
    if (host && !madeDir) {
      await run(
        ssh[0],
        [...ssh.slice(1), host, 'mkdir', '-p', path.posix.dirname(file)],
        RUN_TIMEOUT_MS
      );
      madeDir = true;
    }
    const rsyncArgs = host ? ['-e', ssh.join(' '), `--timeout=${RUN_TIMEOUT_MS / 1000}`] : [];
    // --checksum: a snapshot is often the same size as the last one (whole
    // pages) and made in the same second, which the size+mtime check skips
    await run('rsync', ['--checksum', ...rsyncArgs, scratchFile, target], RUN_TIMEOUT_MS);
  }

  /** Run a sync now (one at a time; a call while one runs queues one more). */
  function sync() {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    clearTimeout(timer);
    timer = null;
    state.state = 'syncing';
    running = (async () => {
      try {
        await copy();
        state.state = 'ok';
        state.lastSuccessAt = Date.now();
        state.error = null;
      } catch (err) {
        if (state.error === null) state.failure += 1; // a new episode
        state.state = 'failed';
        state.lastFailureAt = Date.now();
        state.error = err.message;
      } finally {
        running = null;
      }
      if (stopped) return;
      if (again) {
        again = false;
        state.state = 'pending';
        arm(debounceMs);
      } else if (state.state === 'failed') {
        arm(retryMs);
      }
    })();
    return running;
  }

  return {
    /** A change was committed: sync once the burst is over. */
    schedule() {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      if (state.state !== 'failed') state.state = 'pending';
      arm(debounceMs);
    },
    sync,
    status: () => ({ ...state }),
    /** Wait for the sync in flight, if any. */
    settled: () => running || Promise.resolve(),
    stop() {
      stopped = true;
      clearTimeout(timer);
      timer = null;
    },
  };
}

module.exports = { createBackupSync, DEBOUNCE_MS, RETRY_MS };
