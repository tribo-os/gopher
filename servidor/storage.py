from contextlib import contextmanager
import os
from pathlib import Path
import sqlite3
import stat
import time

CACHE_SECONDS = 24 * 60 * 60
CACHE_BYTES = 96 * 1024 * 1024
DEFAULT_ROOT = Path('/var/tmp') / f'tribo-gopher-{os.getuid()}'
DATA_ROOT = Path(os.environ.get('TRIBO_GOPHER_DATA', DEFAULT_ROOT))
PUBLICATION_ROOT = Path(os.environ.get('TRIBO_GOPHER_PUBLICATION', DATA_ROOT / 'publicacao'))


def private_directory(path):
    path.mkdir(mode=0o700, exist_ok=True)
    metadata = path.lstat()
    if not stat.S_ISDIR(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o022:
        raise OSError('A pasta de dados do Gopher precisa pertencer ao usuário do aplicativo.')
    return path.resolve()


@contextmanager
def database():
    root = private_directory(DATA_ROOT)
    db = sqlite3.connect(root / 'gopher.sqlite', timeout=5)
    try:
        with db:
            db.execute('''CREATE TABLE IF NOT EXISTS servers (
                host TEXT NOT NULL, port INTEGER NOT NULL, title TEXT NOT NULL,
                source TEXT NOT NULL, visited_at INTEGER, PRIMARY KEY(host, port))''')
            db.execute('''CREATE TABLE IF NOT EXISTS entrypoints (
                host TEXT NOT NULL, port INTEGER NOT NULL, selector TEXT NOT NULL,
                PRIMARY KEY(host, port))''')
            db.execute('''CREATE TABLE IF NOT EXISTS cache (
                host TEXT NOT NULL, port INTEGER NOT NULL, selector TEXT NOT NULL,
                saved_at INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY(host, port, selector))''')
            yield db
    finally:
        db.close()


def cache_entry(key):
    with database() as db:
        return db.execute('SELECT content, saved_at FROM cache WHERE host=? AND port=? AND selector=?',
                          key).fetchone()


def store_cache(key, content):
    with database() as db:
        db.execute('INSERT OR REPLACE INTO cache VALUES (?, ?, ?, ?, ?)', (*key, int(time.time()), content))
        size = db.execute('SELECT COALESCE(SUM(length(content)), 0) FROM cache').fetchone()[0]
        if size > CACHE_BYTES:
            rows = db.execute('SELECT rowid, length(content) FROM cache ORDER BY saved_at, rowid').fetchall()
            for rowid, length in rows:
                db.execute('DELETE FROM cache WHERE rowid=?', (rowid,))
                size -= length
                if size <= CACHE_BYTES:
                    break


def stats():
    with database() as db:
        entries, size = db.execute('SELECT COUNT(*), COALESCE(SUM(length(content)), 0) FROM cache').fetchone()
    return {'entries': entries, 'bytes': size}


def clear_cache():
    with database() as db:
        db.execute('DELETE FROM cache')
    root = private_directory(DATA_ROOT)
    with sqlite3.connect(root / 'gopher.sqlite', timeout=5) as db:
        db.execute('VACUUM')
    return stats()


def remember(host, port, title, source, *, visited=False, selector=None):
    remember_many([(host, port, title, source, int(time.time()) if visited else None, selector)])


def remember_many(rows):
    rows = list(rows)
    with database() as db:
        db.executemany('''INSERT INTO servers VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(host, port) DO UPDATE SET
                title=CASE WHEN excluded.source='Favorito' OR
                    (excluded.source='Floodgap' AND servers.source!='Favorito')
                    THEN excluded.title ELSE servers.title END,
                source=CASE WHEN servers.source='Favorito' THEN servers.source
                    WHEN excluded.source IN ('Floodgap', 'Favorito') THEN excluded.source ELSE servers.source END,
                visited_at=COALESCE(excluded.visited_at, servers.visited_at)''',
                       (row[:5] for row in rows))
        db.executemany('''INSERT INTO entrypoints VALUES (?, ?, ?)
            ON CONFLICT(host, port) DO UPDATE SET selector=excluded.selector
            WHERE (SELECT source FROM servers WHERE host=excluded.host AND port=excluded.port)!='Favorito'
               OR ?='Favorito' ''',
                       ((host, port, selector, source) for host, port, _, source, _, selector in rows
                        if selector is not None))


def directory():
    with database() as db:
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute('''SELECT servers.*, COALESCE(entrypoints.selector, '') AS selector
            FROM servers LEFT JOIN entrypoints USING(host, port)
            ORDER BY source='Favorito' DESC, visited_at DESC, title COLLATE NOCASE''')]
