#!/usr/bin/env python3
"""Receive the dev server's puzzle-database backups (home LAN only).

The dev server (server/backupSync.js) PUTs a consistent snapshot of
data/puzzles.db here after every change. This replaced an rsync over ssh,
whose key needs Touch ID on every use.

    PUT /puzzles.dev.db   body = the SQLite file; optional X-Content-SHA256
    GET /status           JSON: each backup's size and mtime

Only the names in NAMES can be written, into BACKUP_DIR. A body must be a
SQLite database that passes `PRAGMA quick_check` (and match its checksum,
when one is sent) before it replaces the old copy (write to a temp file,
fsync, rename: the copy is never half written).

It listens on 127.0.0.1 only; nginx (deploy/pi/nginx-resound-backup.conf)
puts it on http://hugopi.resound-backup for the home LAN and nobody else.
Stdlib only (the Pi has no Node sqlite). Run by resound-backup.service.
"""
import hashlib
import json
import os
import sqlite3
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = int(os.environ.get("RESOUND_BACKUP_PORT", "5011"))
BACKUP_DIR = os.path.expanduser(os.environ.get("RESOUND_BACKUP_DIR", "~/resound/backups"))
NAMES = ("puzzles.dev.db",)
MAX_BYTES = 256 * 1024 * 1024
SQLITE_MAGIC = b"SQLite format 3\x00"


def check_database(file):
    """None if `file` is a sound SQLite database, else why not."""
    with open(file, "rb") as f:
        if f.read(len(SQLITE_MAGIC)) != SQLITE_MAGIC:
            return "not a SQLite database"
    try:
        db = sqlite3.connect(f"file:{file}?immutable=1", uri=True)
        try:
            result = db.execute("PRAGMA quick_check").fetchone()[0]
        finally:
            db.close()
    except sqlite3.Error as err:
        return f"unreadable: {err}"
    return None if result == "ok" else f"quick_check: {result}"


class Handler(BaseHTTPRequestHandler):
    server_version = "resound-backup/1"

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/status":
            self.reply(404, {"error": "not found"})
            return
        backups = {}
        for name in NAMES:
            path = os.path.join(BACKUP_DIR, name)
            if os.path.exists(path):
                st = os.stat(path)
                backups[name] = {"bytes": st.st_size, "mtime": int(st.st_mtime)}
        self.reply(200, {"ok": True, "backups": backups})

    def do_PUT(self):
        name = self.path.lstrip("/")
        if name not in NAMES:
            self.reply(404, {"error": "unknown backup name"})
            return
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self.reply(411, {"error": "Content-Length required"})
            return
        if length <= 0 or length > MAX_BYTES:
            self.reply(413, {"error": f"size must be 1..{MAX_BYTES} bytes"})
            return

        os.makedirs(BACKUP_DIR, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=f".{name}.", dir=BACKUP_DIR)
        try:
            digest = hashlib.sha256()
            with os.fdopen(fd, "wb") as out:
                left = length
                while left > 0:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        break
                    out.write(chunk)
                    digest.update(chunk)
                    left -= len(chunk)
                out.flush()
                os.fsync(out.fileno())
            if left > 0:
                self.reply(400, {"error": "body shorter than Content-Length"})
                return
            want = (self.headers.get("X-Content-SHA256") or "").strip().lower()
            if want and want != digest.hexdigest():
                self.reply(400, {"error": "checksum mismatch"})
                return
            problem = check_database(tmp)
            if problem:
                self.reply(422, {"error": problem})
                return
            os.chmod(tmp, 0o644)
            os.replace(tmp, os.path.join(BACKUP_DIR, name))
            tmp = None
            self.reply(200, {"ok": True, "bytes": length, "sha256": digest.hexdigest()})
        finally:
            if tmp and os.path.exists(tmp):
                os.unlink(tmp)

    def log_message(self, fmt, *args):  # journald gets one line per request
        print(f"{self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
