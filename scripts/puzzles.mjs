#!/usr/bin/env node
/**
 * The puzzle database from the command line (server/puzzleStore.js).
 *
 *   node scripts/puzzles.mjs list                     id, name, revisions; deleted puzzles last
 *   node scripts/puzzles.mjs import <file|dir>...     upsert; a dir in its manifest.json order
 *   node scripts/puzzles.mjs export <id> [file]       a puzzle's JSON (stdout, or to file)
 *   node scripts/puzzles.mjs revisions <id>           its revisions, newest first
 *   node scripts/puzzles.mjs restore <id> [revision]  make a revision current (default: newest);
 *                                                     brings back a deleted puzzle
 *   node scripts/puzzles.mjs bundle <entry> <file>    the network a publish ships (deploy/publish.sh)
 *
 * Options: --db <file> (default data/puzzles.db, or $RESOUND_PUZZLES_DB).
 * The dev server sees the CLI's commits within seconds and backs them up to
 * the Pi; it serves them on the next request.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
// Node's ESM loader needs the extension (CommonJS modules, shared with the dev server)
/* eslint-disable import/extensions */
import storeModule from '../server/puzzleStore.js';
import bundleModule from '../server/puzzleBundle.js';
/* eslint-enable import/extensions */

const { openPuzzleStore } = storeModule;
const { bundleFrom } = bundleModule;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `usage: node scripts/puzzles.mjs [--db <file>] <command>
  list
  import <file|dir>...
  export <id> [file]
  revisions <id>
  restore <id> [revision]
  bundle <entry> <file>`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
let dbFile = process.env.RESOUND_PUZZLES_DB || path.join(ROOT, 'data/puzzles.db');
const dbFlag = args.indexOf('--db');
if (dbFlag >= 0) {
  dbFile = args[dbFlag + 1];
  if (!dbFile) fail(USAGE);
  args.splice(dbFlag, 2);
}
const [command, ...rest] = args;

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return fail(`Can't read ${file}: ${err.message}`);
  }
};
const pretty = (json) => `${JSON.stringify(json, null, 2)}\n`;
const when = (ms) => new Date(ms).toLocaleString();

/** The puzzle files to import, in order: a dir's manifest order, then its other files. */
function importFiles(targets) {
  return targets.flatMap((target) => {
    if (!fs.statSync(target).isDirectory()) return [target];
    const manifestFile = path.join(target, 'manifest.json');
    const listed = fs.existsSync(manifestFile)
      ? (readJson(manifestFile).puzzles || []).map(({ id }) => `${id}.json`)
      : [];
    const others = fs
      .readdirSync(target)
      .filter((f) => f.endsWith('.json') && f !== 'manifest.json' && !listed.includes(f))
      .sort();
    return [...listed, ...others].map((f) => path.join(target, f));
  });
}

function run() {
  if (!command) fail(USAGE);
  const store = openPuzzleStore(dbFile);
  try {
    switch (command) {
      case 'list': {
        store.list().forEach(({ id, name, difficulty }) => {
          const revisions = store.revisions(id).length;
          console.log(`${id}\t${name ?? ''}\t${difficulty ?? ''}\t${revisions} revisions`);
        });
        const deleted = store.deleted();
        if (deleted.length) {
          console.log('\ndeleted (bring back with: restore <id>):');
          deleted.forEach(({ id, revision, deletedAt }) => {
            console.log(`${id}\trevision ${revision}\t${when(deletedAt)}`);
          });
        }
        break;
      }
      case 'import': {
        if (!rest.length) fail(USAGE);
        importFiles(rest).forEach((file) => {
          const puzzle = readJson(file);
          const { changed, created } = store.save(puzzle, { reason: 'import' });
          let verdict = 'updated';
          if (created) verdict = 'added';
          else if (!changed) verdict = 'unchanged';
          console.log(`${verdict}\t${puzzle.id}\t(${file})`);
        });
        break;
      }
      case 'export': {
        const [id, file] = rest;
        const puzzle = id && store.get(id);
        if (!puzzle) fail(`No puzzle "${id}"`);
        if (file) fs.writeFileSync(file, pretty(puzzle));
        else process.stdout.write(pretty(puzzle));
        break;
      }
      case 'revisions': {
        const [id] = rest;
        if (!id) fail(USAGE);
        const revisions = store.revisions(id);
        if (!revisions.length) console.log(`No revisions of "${id}"`);
        revisions.forEach((r) => {
          console.log(`${r.id}\t${when(r.createdAt)}\tbefore ${r.reason}\t${r.name ?? ''}`);
        });
        break;
      }
      case 'restore': {
        const [id, revision] = rest;
        if (!id) fail(USAGE);
        if (revision !== undefined && !/^\d+$/.test(revision)) fail(`Bad revision "${revision}"`);
        const puzzle = store.restore(id, revision === undefined ? undefined : Number(revision));
        console.log(
          `restored ${puzzle.id}${revision === undefined ? '' : ` to revision ${revision}`}`
        );
        break;
      }
      case 'bundle': {
        const [entry, file] = rest;
        if (!entry || !file) fail(USAGE);
        const bundle = bundleFrom(store, entry);
        fs.writeFileSync(file, JSON.stringify(bundle));
        console.log(`bundle: ${bundle.puzzles.map((p) => p.id).join(', ')}`);
        break;
      }
      default:
        fail(USAGE);
    }
  } catch (err) {
    fail(err.message);
  } finally {
    store.close();
  }
}

run();
