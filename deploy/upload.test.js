/**
 * deploy/upload.sh, run against a local web root (rsync treats one like the
 * Pi's): a deploy never takes away a file the page before it still needs.
 * New assets and unhashed files land before index.html changes, the
 * previous deploy's assets stay, and only older ones are pruned. Re-running
 * a deploy is harmless, a deploy that stopped once its index.html was live
 * still gets its assets kept, and unchanged files keep their ETags. The web
 * root's puzzles/ (deploy/publish.sh's) is never touched.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const UPLOAD = path.join(__dirname, 'upload.sh');
const LONG_AGO = new Date('2020-01-01T00:00:00Z');

let tmp;
let root; // The web root

/**
 * A staged build as build-stage.mjs leaves one: assets, unhashed files (a
 * favicon), index.html, the asset list. `puzzles` puts a puzzles/ dir in it
 * too (the stage never has one; the upload must ignore it anyway).
 */
function stage(name, { assets, files = { 'favicon.svg': '<svg/>' }, puzzles = null }) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  assets.forEach((file) => fs.writeFileSync(path.join(dir, 'assets', file), `// ${file}`));
  Object.entries(files).forEach(([file, text]) => {
    fs.writeFileSync(path.join(dir, file), text);
  });
  if (puzzles) {
    fs.mkdirSync(path.join(dir, 'puzzles'));
    Object.entries(puzzles).forEach(([file, json]) => {
      fs.writeFileSync(path.join(dir, 'puzzles', file), json);
    });
  }
  const scripts = assets.map((file) => `<script src="/assets/${file}"></script>`);
  fs.writeFileSync(path.join(dir, 'index.html'), scripts.join('\n'));
  fs.writeFileSync(path.join(dir, '.deploy-assets'), `${[...assets].sort().join('\n')}\n`);
  return dir;
}

const deploy = (dir) => execFileSync('bash', [UPLOAD, dir, root], { stdio: 'pipe' });
const served = (dir) => fs.readdirSync(path.join(root, dir)).sort();
const servedFile = (file) => path.join(root, file);

/**
 * A deploy that stops once index.html has landed, before it records its
 * assets: a stale file it can't delete (a root-owned leftover, say) makes
 * rsync exit 23 there.
 */
function deployStoppingAfterIndex(dir) {
  const stuck = servedFile('stuck');
  fs.mkdirSync(stuck);
  fs.writeFileSync(path.join(stuck, 'old.txt'), '');
  fs.chmodSync(stuck, 0o555);
  try {
    expect(() => deploy(dir)).toThrow();
  } finally {
    fs.chmodSync(stuck, 0o755);
    fs.rmSync(stuck, { recursive: true });
  }
  expect(fs.readFileSync(servedFile('index.html'), 'utf8')).toBe(
    fs.readFileSync(path.join(dir, 'index.html'), 'utf8')
  );
}

const V1 = { assets: ['main-1.js', 'three-a.js'] };
const V2 = { assets: ['main-2.js', 'three-a.js'] };
const V3 = { assets: ['main-3.js', 'three-a.js'] };
const V4 = { assets: ['main-4.js', 'three-a.js'] };
const V5 = { assets: ['main-5.js', 'three-a.js'] };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resound-upload-'));
  root = path.join(tmp, 'www');
  fs.mkdirSync(root);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Uploading a deploy', () => {
  it('serves the new build', () => {
    deploy(stage('v1', V1));

    expect(fs.readFileSync(servedFile('index.html'), 'utf8')).toContain('/assets/main-1.js');
    expect(served('assets')).toEqual(['main-1.js', 'three-a.js']);
  });

  it('puts the new assets and unhashed files in place before index.html changes', () => {
    deploy(stage('v1', V1));
    deploy(stage('v2', { ...V2, files: { 'favicon.svg': '<svg v="2"/>' } }));

    const changed = (file) => fs.statSync(servedFile(file)).ctimeMs;
    const index = changed('index.html');
    expect(changed('assets/main-2.js')).toBeLessThan(index);
    expect(changed('favicon.svg')).toBeLessThan(index);
  });

  it("keeps the previous deploy's assets", () => {
    deploy(stage('v1', V1));
    deploy(stage('v2', V2));

    expect(served('assets')).toEqual(['main-1.js', 'main-2.js', 'three-a.js']);
  });

  it('prunes the assets of deploys older than the previous one', () => {
    deploy(stage('v1', V1));
    deploy(stage('v2', V2));
    deploy(stage('v3', V3));

    expect(served('assets')).toEqual(['main-2.js', 'main-3.js', 'three-a.js']);
  });

  it('prunes nothing more when the live build is uploaded again', () => {
    deploy(stage('v1', V1));
    deploy(stage('v2', V2));
    deploy(stage('v2-again', V2));

    expect(served('assets')).toEqual(['main-1.js', 'main-2.js', 'three-a.js']);
  });

  it('prunes nothing on a web root with no record of its last deploy', () => {
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(servedFile('assets/main-0.js'), '// before the asset record existed');

    deploy(stage('v1', V1));

    expect(served('assets')).toEqual(['main-0.js', 'main-1.js', 'three-a.js']);
  });

  it('removes unhashed files the new build dropped', () => {
    deploy(stage('v1', { ...V1, files: { 'favicon.svg': '<svg/>', 'old.txt': 'old' } }));
    deploy(stage('v2', V2));

    expect(fs.existsSync(servedFile('old.txt'))).toBe(false);
    expect(fs.existsSync(servedFile('favicon.svg'))).toBe(true);
  });

  it('leaves an unchanged file untouched, so its ETag survives', () => {
    deploy(stage('v1', V1));
    fs.utimesSync(servedFile('favicon.svg'), LONG_AGO, LONG_AGO);

    deploy(stage('v2', V2));

    expect(fs.statSync(servedFile('favicon.svg')).mtime).toEqual(LONG_AGO);
  });

  it("never touches the web root's published puzzles, whatever the stage holds", () => {
    const published = path.join(root, 'puzzles');
    fs.mkdirSync(published);
    ['manifest.json', 'poc-a.json', 'poc-a.json.gz', 'preload.js'].forEach((file) => {
      fs.writeFileSync(path.join(published, file), `published ${file}`);
      fs.utimesSync(path.join(published, file), LONG_AGO, LONG_AGO);
    });

    deploy(stage('v1', V1)); // no puzzles/ at all: the delete pass must spare it
    deploy(stage('v2', { ...V2, puzzles: { 'poc-a.json': '{"stale":true}', 'new.json': '{}' } }));

    expect(served('puzzles')).toEqual([
      'manifest.json',
      'poc-a.json',
      'poc-a.json.gz',
      'preload.js',
    ]);
    served('puzzles').forEach((file) => {
      expect(fs.readFileSync(path.join(published, file), 'utf8')).toBe(`published ${file}`);
      expect(fs.statSync(path.join(published, file)).mtime).toEqual(LONG_AGO);
    });
  });
});

describe('A deploy that stopped after switching index.html', () => {
  it('leaves its assets for the next deploy to keep: its page was live', () => {
    deploy(stage('v1', V1));
    deploy(stage('v2', V2));
    deployStoppingAfterIndex(stage('v3', V3));

    deploy(stage('v4', V4));

    expect(served('assets')).toEqual(['main-2.js', 'main-3.js', 'main-4.js', 'three-a.js']);
  });

  it('is pruned as usual once a deploy after it completes', () => {
    deploy(stage('v1', V1));
    deploy(stage('v2', V2));
    deployStoppingAfterIndex(stage('v3', V3));
    deploy(stage('v4', V4));

    deploy(stage('v5', V5));

    expect(served('assets')).toEqual(['main-4.js', 'main-5.js', 'three-a.js']);
  });

  it('leaves nothing to prune by on a web root with no record of its last deploy', () => {
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(servedFile('assets/main-0.js'), '// before the asset record existed');
    deployStoppingAfterIndex(stage('v1', V1));

    deploy(stage('v2', V2));

    expect(served('assets')).toEqual(['main-0.js', 'main-1.js', 'main-2.js', 'three-a.js']);
  });
});
