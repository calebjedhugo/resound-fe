#!/usr/bin/env python3
"""Publish a Resound puzzle network on the Pi: the production puzzle database
and the static files nginx serves from it. Run by deploy/publish.sh over ssh;
stdlib only (Python 3.9+; the Pi has 3.11 and no Node sqlite).

  publish.py publish <bundle.json> [--db FILE] [--webroot DIR]
  publish.py render [--db FILE] [--webroot DIR]

publish: in ONE transaction, replace the database's puzzles with the bundle's
(scripts/puzzles.mjs bundle: {"entry": id, "puzzles": [entry, ...]}) and log
the publish (time, entry, ids); then render.

render: write the webroot's puzzles/ from the database alone: each <id>.json,
manifest.json (the entry first: the game boots into it), and preload.js (the
page's preload links: the level a page load enters, a listed ?puzzle= deep
link's or else the first, its linked neighbours and theirs), each with a level-9
.gz beside it for nginx's gzip_static (none when gzip wouldn't shrink it).
Written so no page load 404s: the levels first, then manifest.json and
preload.js, and only then are files of levels no longer published removed.
A file whose bytes are unchanged is not rewritten (its ETag survives), and
each write is atomic (a temporary file renamed into place).
"""
import argparse
import datetime
import gzip
import json
import os
import re
import sqlite3
import sys

DEFAULT_DB = os.path.expanduser('~/resound/resound.db')
DEFAULT_WEBROOT = '/var/www/resound.calebhugo.com'
ID_PATTERN = re.compile(r'^[A-Za-z0-9_-]+$')
# What render writes into puzzles/ (and so what it may remove)
RENDERED = re.compile(r'^(?:[A-Za-z0-9_-]+\.json|preload\.js)(?:\.gz)?$')

SCHEMA = """
CREATE TABLE IF NOT EXISTS puzzles (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS publishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  published_at TEXT NOT NULL,
  entry TEXT NOT NULL,
  ids TEXT NOT NULL
);
"""


class PublishError(Exception):
    pass


def linked_ids(puzzle):
    """The puzzle ids a puzzle's gates link to, in order, once each."""
    ids = []
    for entity in puzzle.get('entities') or []:
        if not isinstance(entity, dict):
            continue
        link = entity.get('link')
        if entity.get('type') == 'gate' and isinstance(link, dict):
            target = link.get('puzzleId')
            if isinstance(target, str) and target not in ids:
                ids.append(target)
    return ids


def check_bundle(bundle):
    """The bundle's puzzles, entry first; raises PublishError if it isn't publishable."""
    puzzles = bundle.get('puzzles') if isinstance(bundle, dict) else None
    if not puzzles:
        raise PublishError('The bundle has no puzzles')
    ids = [p.get('id') if isinstance(p, dict) else None for p in puzzles]
    for pid in ids:
        if not isinstance(pid, str) or not ID_PATTERN.match(pid):
            raise PublishError('Invalid puzzle id: %r' % (pid,))
    if len(set(ids)) != len(ids):
        raise PublishError('A puzzle is in the bundle twice')
    if bundle.get('entry') != ids[0]:
        raise PublishError('The entry must be the first puzzle')
    missing = ['%s -> %s' % (p['id'], t) for p in puzzles for t in linked_ids(p) if t not in ids]
    if missing:
        raise PublishError('Links to puzzles not in the bundle: ' + ', '.join(missing))
    return puzzles


def summary_value(value):
    """A manifest entry carries a name or difficulty that is a string or a number."""
    return isinstance(value, (str, int, float)) and not isinstance(value, bool)


def open_db(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    db = sqlite3.connect(path, isolation_level=None)
    db.executescript(SCHEMA)
    return db


def publish(bundle, db_path):
    """Replace the database's puzzles with the bundle's, logging the publish."""
    puzzles = check_bundle(bundle)
    db = open_db(db_path)
    try:
        db.execute('BEGIN IMMEDIATE')
        try:
            db.execute('DELETE FROM puzzles')
            db.executemany(
                'INSERT INTO puzzles (id, position, data) VALUES (?, ?, ?)',
                [(p['id'], i, json.dumps(p, ensure_ascii=False)) for i, p in enumerate(puzzles)],
            )
            db.execute(
                'INSERT INTO publishes (published_at, entry, ids) VALUES (?, ?, ?)',
                (
                    datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
                    puzzles[0]['id'],
                    json.dumps([p['id'] for p in puzzles]),
                ),
            )
            db.execute('COMMIT')
        except BaseException:
            db.execute('ROLLBACK')
            raise
    finally:
        db.close()


def preload_script(chains, entry):
    return (
        "// The puzzle JSON this page load's boot fetches after the manifest: the\n"
        "// level it enters (a listed ?puzzle=<id> deep link's, else the first) and\n"
        "// that level's linked neighbors and theirs. Written by deploy/pi/publish.py at publish time\n"
        "(() => {\n"
        "  const chains = new Map(Object.entries(%s));\n"
        "  const requested = new URLSearchParams(window.location.search).get('puzzle');\n"
        "  const entered = chains.has(requested) ? requested : %s;\n"
        "  chains.get(entered).forEach((id) => {\n"
        "    const link = document.createElement('link');\n"
        "    link.rel = 'preload';\n"
        "    link.href = `/puzzles/${id}.json`;\n"
        "    link.as = 'fetch';\n"
        "    link.crossOrigin = 'anonymous';\n"
        "    document.head.appendChild(link);\n"
        "  });\n"
        "})();\n"
    ) % (json.dumps(chains, ensure_ascii=False), json.dumps(entry))


def write_if_changed(path, data):
    """Write bytes atomically unless the file already holds them. True if written."""
    try:
        with open(path, 'rb') as f:
            if f.read() == data:
                return False
    except FileNotFoundError:
        pass
    tmp = os.path.join(os.path.dirname(path), '.%s.tmp' % os.path.basename(path))
    with open(tmp, 'wb') as f:
        f.write(data)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    return True


def write_with_gz(directory, name, text):
    """name and name.gz (level 9; none if gzip wouldn't shrink it). The .gz goes first."""
    data = text.encode('utf-8')
    gz = gzip.compress(data, compresslevel=9, mtime=0)
    gz_path = os.path.join(directory, name + '.gz')
    if len(gz) < len(data):
        write_if_changed(gz_path, gz)
    elif os.path.exists(gz_path):
        os.remove(gz_path)
    write_if_changed(os.path.join(directory, name), data)


def render(db_path, webroot):
    """Write webroot/puzzles from the database. Returns the ids rendered, entry first."""
    db = open_db(db_path)
    try:
        rows = db.execute('SELECT id, data FROM puzzles ORDER BY position').fetchall()
    finally:
        db.close()
    if not rows:
        raise PublishError('Nothing published yet: the database has no puzzles')
    puzzles = [json.loads(data) for _, data in rows]
    ids = [p['id'] for p in puzzles]
    out = os.path.join(webroot, 'puzzles')
    os.makedirs(out, exist_ok=True)

    # 1. The levels
    for puzzle in puzzles:
        write_with_gz(out, puzzle['id'] + '.json', json.dumps(puzzle, indent=2, ensure_ascii=False) + '\n')

    # 2. The manifest and the preload script: from here page loads use this set
    manifest = {
        'puzzles': [
            dict(
                [('id', p['id'])]
                + [(key, p[key]) for key in ('name', 'difficulty') if summary_value(p.get(key))]
            )
            for p in puzzles
        ]
    }
    # A level is loaded with its neighbors' files (the walls their doors share),
    # and so is each neighbor: two doors deep in all
    by_id = {p['id']: p for p in puzzles}

    def chain_of(entered):
        chain = [entered]
        for _ in range(2):
            chain += [t for i in list(chain) for t in linked_ids(by_id[i]) if t in by_id]
            chain = list(dict.fromkeys(chain))
        return chain

    chains = {i: chain_of(i) for i in ids}
    write_with_gz(out, 'manifest.json', json.dumps(manifest, indent=2, ensure_ascii=False) + '\n')
    write_with_gz(out, 'preload.js', preload_script(chains, ids[0]))

    # 3. Files of levels no longer published
    keep = {i + '.json' for i in ids} | {'manifest.json', 'preload.js'}
    for name in sorted(os.listdir(out)):
        base = name[:-3] if name.endswith('.gz') else name
        if RENDERED.match(name) and base not in keep:
            os.remove(os.path.join(out, name))
    return ids


def main(argv=None):
    parser = argparse.ArgumentParser(description='Publish Resound puzzles on the Pi.')
    sub = parser.add_subparsers(dest='command', required=True)
    for name in ('publish', 'render'):
        p = sub.add_parser(name)
        if name == 'publish':
            p.add_argument('bundle')
        p.add_argument('--db', default=DEFAULT_DB)
        p.add_argument('--webroot', default=DEFAULT_WEBROOT)
    args = parser.parse_args(argv)
    try:
        if args.command == 'publish':
            with open(args.bundle, encoding='utf-8') as f:
                publish(json.load(f), args.db)
        ids = render(args.db, args.webroot)
    except (PublishError, OSError, ValueError, sqlite3.Error) as err:
        print('publish.py: %s' % err, file=sys.stderr)
        return 1
    print('live: %s (entry %s)' % (', '.join(ids), ids[0]))
    return 0


if __name__ == '__main__':
    sys.exit(main())
