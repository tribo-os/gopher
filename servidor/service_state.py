"""Shared service intent and private control socket."""
import json
import os
import socket
from pathlib import Path
from tempfile import NamedTemporaryFile

from servidor import storage

CONFIG = 'servidor.json'
ERROR = 'servidor-erro.json'
SOCKET = 'servidor.sock'
DEFAULTS = {'enabled': False, 'port': 7070, 'lan': True, 'host': ''}


def data_path(name):
    return storage.private_directory(storage.DATA_ROOT) / name


def load(name, default):
    path = data_path(name)
    return json.loads(path.read_text()) if path.is_file() else default


def options():
    return DEFAULTS | load(CONFIG, {})


def write(name, value):
    path = data_path(name)
    with NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as output:
        stage = Path(output.name)
        try:
            json.dump(value, output)
            output.flush()
            os.fsync(output.fileno())
            stage.replace(path)
        finally:
            stage.unlink(missing_ok=True)


def command(action):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(12 if action == 'check' else 1)
        try:
            client.connect(str(data_path(SOCKET)))
        except (FileNotFoundError, ConnectionRefusedError):
            return None
        client.sendall(action.encode() + b'\n')
        with client.makefile('rb') as stream:
            message = stream.readline(16385)
    return json.loads(message) if message else None
