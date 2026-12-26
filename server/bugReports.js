/**
 * Bug reports from the game (src/ui/BugReporter.js), written where they
 * outlive every shutdown: data/bug-reports/<when>-<area>/, each with
 *   report.md        the player's words, where they stood, how to go there
 *   snapshot.json    the world at that moment (`world`: a saved game)
 *   screenshot.png   the frame
 * A folder is written under a temporary name and renamed once complete.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const PNG = 'data:image/png;base64,';
// A cell of the level grid, in world units (src/core/constants WORLD_SCALE)
const CELL = 3;

/** The checked-out commit, "+" when files were changed since, or 'unknown'. */
function codeVersion(root) {
  return new Promise((resolve) => {
    execFile('git', ['describe', '--always', '--dirty=+'], { cwd: root }, (err, stdout) => {
      resolve(err ? 'unknown' : stdout.trim());
    });
  });
}

const pitches = (song) =>
  song
    .flat()
    .map((n) => (n && n.pitch) || '-')
    .join(' ');

function describe({ note, snapshot }, code, folder) {
  const { world } = snapshot;
  const { position, inventory, elevation } = world.player;
  const cell = (v) => (v / CELL).toFixed(1);
  const held = inventory.filter(Boolean).map((slot) => pitches(slot.spec.song));
  return `# Bug report: ${world.areaName}

${note.trim() || '(no words given)'}

- When: ${snapshot.at} (code ${code})
- Where: ${world.areaId}, cell x ${cell(position.x)}, z ${cell(position.z)}, storey ${elevation}
- World entered at: ${world.entryId}, beat ${world.beat.toFixed(1)}
- Holding: ${held.length ? held.join(' | ') : 'nothing'}
- Errors logged: ${snapshot.errors.length}

![screenshot](screenshot.png)

To stand there: open http://localhost:5182/, then in the console
\`__resoundDebug.resume((await (await fetch('/api/bug-reports/${folder}/snapshot.json')).json()).world)\`
(\`.earlier\` has the world's saves of the minute before, oldest first.)
`;
}

/**
 * @param {string} dir - data/bug-reports
 * @param {{note: string, screenshot: string, snapshot: object}} report
 * @param {string} root - the repository
 * @returns {Promise<string>} the folder's name
 */
async function writeBugReport(dir, report, root) {
  const { snapshot, screenshot } = report;
  if (!snapshot || !snapshot.world || !String(screenshot).startsWith(PNG)) {
    throw new Error('Not a bug report');
  }
  const when = new Date(snapshot.at).toISOString().slice(0, 19).replace(/:/g, '-');
  const area = String(snapshot.world.areaId).replace(/[^\w-]/g, '_');
  let folder = `${when}-${area}`;
  for (let n = 2; fs.existsSync(path.join(dir, folder)); n += 1) folder = `${when}-${area}-${n}`;
  const text = describe({ note: '', ...report }, await codeVersion(root), folder);
  const partial = path.join(dir, `.${folder}.partial`);
  fs.mkdirSync(partial, { recursive: true });
  fs.writeFileSync(path.join(partial, 'report.md'), text);
  fs.writeFileSync(path.join(partial, 'snapshot.json'), JSON.stringify(snapshot, null, 1));
  fs.writeFileSync(
    path.join(partial, 'screenshot.png'),
    Buffer.from(screenshot.slice(PNG.length), 'base64')
  );
  fs.renameSync(partial, path.join(dir, folder));
  return folder;
}

/** One report's snapshot (its text), or null. */
function readSnapshot(dir, folder) {
  if (!/^[\w-]+$/.test(folder)) return null;
  const file = path.join(dir, folder, 'snapshot.json');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

module.exports = { writeBugReport, readSnapshot };
