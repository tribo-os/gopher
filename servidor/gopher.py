"""Gopher client, local publisher, and the Tribo OS app worker routes."""
import base64
import binascii
import ipaddress
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from threading import Lock, Thread
import time
import unicodedata
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from servidor import network, protocol, storage

router = APIRouter()
DIRECTORY_HOST = 'gopher.floodgap.com'
DIRECTORY_SELECTOR = '/new'
RECOMMENDED = (
    (DIRECTORY_HOST, 'Floodgap Systems'),
    ('sdf.org', 'SDF Gopherspace'),
    ('tilde.club', 'Tilde Club'),
    ('tilde.town', 'Tilde Town'),
    ('circumlunar.space', 'Circumlunar Space'),
)
READ_LOCK = Lock()
PUBLISH_LOCK = Lock()
SERVER_LOCK = Lock()
SLICE_SIZE = 2 * 1024 * 1024
listeners = {}
active_options = None
public_checks = []
checked_at = 0
MEDIA_FOLDER = 'midia'


class Address(BaseModel):
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(default=70, ge=1, le=65535)


class Browse(Address):
    selector: str = Field(default='', max_length=4096)
    item_type: str = Field(default='1', min_length=1, max_length=1)


class Favorite(Address):
    title: str = Field(default='', max_length=140)
    selector: str | None = Field(default=None, max_length=4096)


class Search(BaseModel):
    query: str = Field(min_length=1, max_length=250)


class Article(BaseModel):
    filename: str = Field(min_length=1, max_length=200)
    content: str = Field(max_length=480_000)


class ServerOptions(BaseModel):
    port: int = Field(default=7070, ge=1024, le=65535)
    lan: bool = True
    host: str = Field(default='', max_length=253)

class Folder(BaseModel):
    parent: str = Field(default='', max_length=160)
    name: str = Field(min_length=1, max_length=72)


class MediaFolder(BaseModel):
    folder: str = Field(default='', max_length=160)


class Upload(BaseModel):
    upload_id: UUID
    filename: str = Field(min_length=1, max_length=200)
    offset: int = Field(ge=0, le=protocol.MAX_MEDIA)
    total: int = Field(gt=0, le=protocol.MAX_MEDIA)
    data: str = Field(min_length=1, max_length=2_900_000)


def address(host):
    try:
        return protocol.hostname(host)
    except (UnicodeError, ValueError) as error:
        raise HTTPException(400, str(error)) from error


def read_remote(host, port, selector, limit):
    host = address(host)
    key = (host, port, selector)
    with READ_LOCK:
        cached = storage.cache_entry(key)
        if cached and len(cached[0]) > limit:
            raise HTTPException(413, 'O item excedeu o limite de prévia.')
        if cached and time.time() - cached[1] < storage.CACHE_SECONDS:
            return cached[0], 'cache'
        try:
            timeout = 11 if host == DIRECTORY_HOST and selector.startswith('/v2/vs') else protocol.NETWORK_TIMEOUT
            data = protocol.fetch(host, port, selector, limit, timeout)
        except (OSError, ValueError) as error:
            if cached:
                return cached[0], 'cache-offline'
            raise HTTPException(502, f'Falha ao ler o servidor Gopher. {error}') from error
        storage.store_cache(key, data)
    return data, 'rede'


def menu_document(data, host, port):
    items, notes = [], []
    for item in protocol.menu(data, host, port):
        label = item['label'].replace('\0', '')[:320]
        kind = item['type']
        if kind == 'i':
            if not label.startswith('gopher://'):
                notes.append(label)
            continue
        try:
            if kind == 'h' and item['selector'].startswith('URL:'):
                url = item['selector'][4:]
                parsed = urlsplit(url)
                if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username:
                    continue
                host_name = parsed.hostname
            elif kind in {'0', '1', '7', '9', 'I', 'g', ';'}:
                host_name = protocol.hostname(item['host'])
                url = protocol.uri(host_name, item['port'], kind, item['selector'])
            else:
                continue
        except (UnicodeError, ValueError):
            continue
        items.append({'label': label.strip() or host_name, 'type': kind, 'host': host_name, 'url': url})
    return {'kind': 'menu', 'items': items, 'notes': '\n'.join(notes).strip()}


@router.post('/browse')
def browse(request: Browse):
    host = address(request.host)
    if request.item_type not in {'0', '1', '7', '9', 'I', 'g', ';'}:
        raise HTTPException(415, 'Este tipo de item não tem prévia.')
    if request.item_type in {'9', 'I', 'g', ';'}:
        preview = protocol.uri(host, request.port, request.item_type, request.selector)
        label = Path(request.selector).name.replace('[', '').replace(']', '') or 'Abrir mídia'
        return {'kind': 'media', 'content': f'![{label}]({preview})', 'source': 'prévia'}
    data, source = read_remote(host, request.port, request.selector, protocol.MAX_TEXT)
    storage.remember(host, request.port, host, 'Visitado', visited=True)
    document = menu_document(data, host, request.port) if request.item_type in {'1', '7'} else {
        'kind': 'text', 'content': protocol.text_item(data)
    }
    return {**document, 'source': source}


@router.post('/search')
def search(request: Search):
    term = ' '.join(request.query.split())
    if not term:
        raise HTTPException(400, 'Digite um termo para pesquisar.')
    selector = '/v2/vs\t' + term
    data, source = read_remote(DIRECTORY_HOST, 70, selector, protocol.MAX_TEXT)
    return {**menu_document(data, DIRECTORY_HOST, 70), 'source': source}


@router.get('/directory')
def directory():
    storage.remember_many((host, 70, title, 'Sugestão', None, None) for host, title in RECOMMENDED)
    return storage.directory()


@router.post('/directory/favorite')
def favorite(request: Favorite):
    host = address(request.host)
    storage.remember(host, request.port, request.title.strip() or host, 'Favorito', selector=request.selector)
    return storage.directory()


@router.post('/directory/sync')
def sync_directory():
    data, source = read_remote(DIRECTORY_HOST, 70, DIRECTORY_SELECTOR, protocol.MAX_TEXT)
    found = {}
    for item in protocol.menu(data, DIRECTORY_HOST, 70):
        if item['type'] != '1':
            continue
        try:
            host = protocol.hostname(item['host'])
        except (UnicodeError, ValueError):
            continue
        if host == DIRECTORY_HOST:
            continue
        key = (host, item['port'])
        found.setdefault(key, (*key, item['label'].strip()[:140] or host, 'Floodgap', None, item['selector']))
    storage.remember_many(found.values())
    return {'count': len(found), 'source': source, 'servers': storage.directory()}


@router.get('/cache')
def cache():
    return storage.stats()


@router.delete('/cache')
def clear():
    with READ_LOCK:
        return storage.clear_cache()


def preview(data, range_header):
    mime = protocol.sniff(data[:256])
    if not mime:
        raise HTTPException(415, 'O conteúdo não é uma imagem ou vídeo compatível.')
    headers = {'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
               'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'"}
    size = len(data)
    if not range_header and not mime.startswith('video/'):
        if size > 4 * 1024 * 1024:
            raise HTTPException(413, 'Esta imagem excede 4 MiB.')
        return Response(data, media_type=mime, headers=headers)
    if not range_header and size <= SLICE_SIZE:
        return Response(data, media_type=mime, headers=headers)
    match = re.fullmatch(r'bytes=(\d{0,12})-(\d{0,12})', range_header or 'bytes=0-')
    if not match or not any(match.groups()):
        raise HTTPException(416, headers={'Content-Range': f'bytes */{size}'})
    start = int(match[1]) if match[1] else max(0, size - int(match[2]))
    end = min(size - 1, start + SLICE_SIZE - 1, int(match[2]) if match[1] and match[2] else size - 1)
    if start > end:
        raise HTTPException(416, headers={'Content-Range': f'bytes */{size}'})
    headers['Content-Range'] = f'bytes {start}-{end}/{size}'
    return Response(data[start:end + 1], status_code=206, media_type=mime, headers=headers)


@router.get('/media')
def media(host: str = Query(min_length=1, max_length=253), port: int = Query(70, ge=1, le=65535),
          selector: str = Query('', max_length=4096), range_header: str | None = Header(None, alias='Range')):
    data, _ = read_remote(host, port, selector, protocol.MAX_MEDIA)
    return preview(data, range_header)


def publication():
    storage.private_directory(storage.DATA_ROOT)
    if os.environ.get('TRIBO_GOPHER_PUBLICATION'):
        # The standalone installation shares its existing publication directory.
        path = storage.PUBLICATION_ROOT
        path.mkdir(mode=0o700, exist_ok=True)
        if not path.is_dir() or path.is_symlink() or path.stat().st_uid != os.getuid():
            raise HTTPException(403, 'Pasta de publicação inválida.')
        return path.resolve()
    return storage.private_directory(storage.PUBLICATION_ROOT)


def published_path(filename, extensions):
    root = publication()
    relative = Path(filename)
    if (relative.is_absolute() or not relative.parts or any(part.startswith('.') for part in relative.parts)
            or any(ord(char) < 32 or char == '\\' for char in filename)
            or relative.suffix.lower() not in extensions):
        raise HTTPException(400, 'Nome ou tipo de arquivo inválido.')
    path = (root / relative).resolve()
    if not path.is_relative_to(root):
        raise HTTPException(400, 'Arquivo fora da publicação.')
    return path


def publication_folder(root, selector):
    try:
        folder = protocol.local_target(root, selector)
    except (ValueError, OSError) as error:
        raise HTTPException(400, 'Pasta fora da publicação.') from error
    if not folder.is_dir() or MEDIA_FOLDER in (part.casefold() for part in folder.relative_to(root).parts):
        raise HTTPException(404, 'Categoria ou subpasta não encontrada.')
    return folder


def category_name(name):
    name = unicodedata.normalize('NFC', name.strip())
    if (not name or len(name.encode()) > 96 or name.casefold() == MEDIA_FOLDER
            or not all(char.isalnum() or char in ' _-' for char in name)):
        raise HTTPException(400, 'Use letras, números, espaços, hífen ou sublinhado no nome da pasta.')
    return name


def ensure_media_folder(folder):
    media = folder / MEDIA_FOLDER
    if media.is_symlink() or (media.exists() and not media.is_dir()):
        raise HTTPException(409, 'O nome midia já está em uso por outro arquivo.')
    media.mkdir(exist_ok=True)
    return media


def replace_file(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = None
    try:
        with NamedTemporaryFile(dir=path.parent, prefix='.', delete=False) as file:
            temp = Path(file.name)
            file.write(content)
        temp.replace(path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


@router.get('/publication')
def list_publication():
    root = publication()
    return [{'name': path.relative_to(root).as_posix(), 'type': protocol.local_item_type(path)}
            for path in sorted(root.rglob('*'))[:2000] if path.is_file() and not path.is_symlink()
            and path.resolve().is_relative_to(root)
            and not any(part.startswith('.') for part in path.relative_to(root).parts)]


@router.get('/publication/tree')
def publication_tree(folder: str = Query('', max_length=160)):
    root = publication()
    current = publication_folder(root, folder)
    relative = current.relative_to(root)
    entries = list(protocol.local_entries(root, current))
    media = current / MEDIA_FOLDER
    media_exists = media.is_dir() and not media.is_symlink()
    return {'folder': relative.as_posix() if relative.parts else '',
            'breadcrumbs': [{'name': part, 'path': Path(*relative.parts[:index + 1]).as_posix()}
                            for index, part in enumerate(relative.parts)],
            'items': [item for item in entries if Path(item['selector']).name != MEDIA_FOLDER],
            'media_exists': media_exists,
            'media': list(protocol.local_entries(root, media)) if media_exists else []}


@router.post('/publication/folder')
def create_category(request: Folder):
    root = publication()
    parent = publication_folder(root, request.parent)
    created = parent / category_name(request.name)
    relative = created.relative_to(root).as_posix()
    if len(relative) > 160:
        raise HTTPException(400, 'O caminho das pastas ficou longo demais.')
    with PUBLISH_LOCK:
        try:
            created.mkdir()
        except FileExistsError as error:
            raise HTTPException(409, 'Já existe um item com esse nome nesta pasta.') from error
    return {'folder': relative}


@router.post('/publication/media-folder')
def create_media_folder(request: MediaFolder):
    root = publication()
    folder = publication_folder(root, request.folder)
    with PUBLISH_LOCK:
        media = ensure_media_folder(folder)
    return {'folder': media.relative_to(root).as_posix()}


@router.get('/publication/browse')
def browse_publication(selector: str = Query('/', max_length=4096)):
    root = publication()
    try:
        target = protocol.local_target(root, selector)
    except (ValueError, OSError) as error:
        raise HTTPException(400, 'Endereço fora da publicação local.') from error
    if target.is_dir():
        return {'kind': 'menu', 'items': list(protocol.local_entries(root, target))}
    if not target.is_file():
        raise HTTPException(404, 'Página indisponível na publicação local.')
    if protocol.local_item_type(target) == '0':
        with target.open('rb') as file:
            data = file.read(protocol.MAX_TEXT + 1)
        if len(data) > protocol.MAX_TEXT:
            raise HTTPException(413, 'A página excede o limite do leitor.')
        return {'kind': 'text', 'content': protocol.decode_text(data)}
    if target.suffix.lower() in protocol.MEDIA_TYPES:
        return {'kind': 'media', 'filename': target.relative_to(root).as_posix()}
    raise HTTPException(415, 'Este arquivo não tem prévia no leitor.')


@router.get('/publication/article')
def article(filename: str = Query(max_length=200)):
    path = published_path(filename, protocol.TEXT_EXTENSIONS)
    if not path.is_file():
        raise HTTPException(404, 'Página indisponível.')
    with path.open('rb') as file:
        data = file.read(protocol.MAX_TEXT + 1)
    if len(data) > protocol.MAX_TEXT:
        raise HTTPException(413, 'A página excede o limite do editor.')
    return {'content': protocol.decode_text(data)}


@router.post('/publication/article')
def save_article(request: Article):
    root = publication()
    path = published_path(request.filename, protocol.TEXT_EXTENSIONS)
    data = request.content.encode()
    if len(data) > protocol.MAX_TEXT:
        raise HTTPException(413, 'A página excede o limite do editor.')
    with PUBLISH_LOCK:
        if not path.is_file():
            if path.parent == root or path.suffix.lower() != '.md':
                raise HTTPException(400, 'Crie páginas Markdown dentro de uma categoria ou subpasta.')
            publication_folder(root, path.parent.relative_to(root).as_posix())
        replace_file(path, data)
    return {'filename': path.relative_to(root).as_posix()}


@router.get('/publication/media')
def published_media(filename: str = Query(max_length=200), range_header: str | None = Header(None, alias='Range')):
    path = published_path(filename, protocol.MEDIA_TYPES)
    if not path.is_file():
        raise HTTPException(404, 'Mídia indisponível.')
    with path.open('rb') as source:
        data = source.read(protocol.MAX_MEDIA + 1)
    if len(data) > protocol.MAX_MEDIA:
        raise HTTPException(413, 'A mídia excede o limite de prévia.')
    return preview(data, range_header)


@router.post('/publication/upload')
def upload(request: Upload):
    # Read paths of existing publications remain valid. New uploads have a fixed layout.
    root = publication()
    name = Path(request.filename)
    if name.parent.name != MEDIA_FOLDER:
        raise HTTPException(400, 'Use a pasta midia desta publicação.')
    parent = publication_folder(root, name.parent.parent.as_posix())
    target = published_path(request.filename, protocol.MEDIA_TYPES)
    if target.parent != parent / MEDIA_FOLDER:
        raise HTTPException(400, 'A mídia precisa ficar na pasta midia da categoria.')
    try:
        data = base64.b64decode(request.data, validate=True)
    except (ValueError, binascii.Error) as error:
        raise HTTPException(400, 'Envio inválido.') from error
    end = request.offset + len(data)
    if not data or len(data) > SLICE_SIZE or end > request.total:
        raise HTTPException(400, 'Trecho do envio inválido.')
    with PUBLISH_LOCK:
        ensure_media_folder(parent)
        uploads = storage.private_directory(storage.DATA_ROOT / 'envios')
        stage = uploads / str(request.upload_id)
        if request.offset == 0:
            for old in uploads.iterdir():
                if old.is_file() and time.time() - old.stat().st_mtime > 3600:
                    old.unlink(missing_ok=True)
            if len(list(uploads.iterdir())) >= 12:
                raise HTTPException(429, 'Há muitos envios em andamento.')
            with stage.open('xb') as file:
                file.write(data)
        else:
            if not stage.is_file() or stage.stat().st_size != request.offset:
                raise HTTPException(409, 'Este envio precisa recomeçar.')
            with stage.open('ab') as file:
                file.write(data)
        if end == request.total:
            with stage.open('rb') as file:
                mime = protocol.sniff(file.read(256))
            if mime != protocol.MEDIA_TYPES[target.suffix.casefold()]:
                stage.unlink()
                raise HTTPException(415, 'O arquivo não corresponde ao formato selecionado.')
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                # Copy into the destination filesystem before the atomic replacement.
                replace_file(target, stage.read_bytes())
            finally:
                stage.unlink(missing_ok=True)
    return {'received': end, 'complete': end == request.total,
            'filename': target.relative_to(root).as_posix()}


def server_status():
    if not listeners:
        config = storage.DATA_ROOT / 'servidor.json'
        options = json.loads(config.read_text()) if config.is_file() else ServerOptions().model_dump()
        return {'running': False, **options, 'public_checks': []}
    port = active_options.port
    local_ip = '127.0.0.1' if 4 in listeners else '::1'
    v4 = network.routed_address(4) if active_options.lan and 4 in listeners else None
    v6 = network.routed_address(6) if active_options.lan and 6 in listeners else None
    lan_hosts = list(dict.fromkeys(str(host) for host in (active_options.host, v4, v6) if host and active_options.lan))
    return {'running': True, **active_options.model_dump(),
            'local_uri': protocol.uri(local_ip, port), 'lan_hosts': lan_hosts,
            'lan_uris': [protocol.uri(host, port) for host in lan_hosts],
            'ipv6_candidate': protocol.uri(str(v6), port) if v6 and protocol.public_address(v6) else None,
            'public_checks': public_checks}


@router.get('/server')
def status():
    with SERVER_LOCK:
        return server_status()


@router.post('/server')
def start(options: ServerOptions):
    global active_options, checked_at
    with SERVER_LOCK:
        if listeners:
            raise HTTPException(409, 'Pare o servidor para mudar a configuração.')
        host = options.host.strip().lower()
        if options.lan and host:
            if not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', host):
                raise HTTPException(400, 'Informe um IPv4 privado ou nome .local.')
            try:
                advertised = ipaddress.ip_address(host)
            except ValueError:
                if not host.endswith('.local'):
                    raise HTTPException(400, 'Para a rede local, informe um IPv4 privado ou nome .local.') from None
            else:
                if advertised.version != 4 or not advertised.is_private or advertised.is_loopback or advertised.is_unspecified:
                    raise HTTPException(400, 'Informe o IPv4 privado do servidor.')
        root = publication()
        options.host = host if options.lan else ''
        binds = {4: '0.0.0.0' if options.lan else '127.0.0.1',
                 6: '::' if options.lan else '::1'}
        pending = {}
        errors = []
        for version, bind in binds.items():
            try:
                instance = protocol.LocalServer(bind, options.port, root, options.host, ipv6=version == 6)
            except OSError as error:
                errors.append(f'IPv{version}: {error.strerror or error}')
                continue
            pending[version] = (instance, Thread(target=instance.serve_forever, daemon=True))
        if not pending:
            raise HTTPException(409, f'Não foi possível abrir a porta {options.port}. ' + ' / '.join(errors))
        started = set()
        try:
            replace_file(storage.DATA_ROOT / 'servidor.json', json.dumps(options.model_dump()).encode())
            for version, (_, worker) in pending.items():
                worker.start()
                started.add(version)
        except BaseException:
            for version, (instance, worker) in pending.items():
                if version in started:
                    instance.shutdown()
                    worker.join()
                instance.server_close()
            raise
        active_options = options
        listeners.update(pending)
        public_checks.clear()
        checked_at = 0
        return server_status()


@router.post('/server/check')
def check_server():
    global checked_at, public_checks
    with SERVER_LOCK:
        if not listeners or not active_options.lan:
            raise HTTPException(409, 'Inicie o servidor com acesso pela rede antes da verificação.')
        if time.monotonic() - checked_at < 20:
            return server_status()
        checked_at = time.monotonic()
        current = active_options
        routes = {version: network.routed_address(version) for version in listeners}
    results = network.check_external_port(current.port, routes)
    with SERVER_LOCK:
        if active_options is current:
            public_checks = results
            for result in public_checks:
                if result['version'] == 4 and 4 in listeners:
                    listeners[4][0].external_address = result.get('address') if result['state'] == 'open' else None
        return server_status()


@router.delete('/server')
def stop():
    global active_options
    with SERVER_LOCK:
        for instance, worker in listeners.values():
            instance.shutdown()
            instance.server_close()
            worker.join()
        listeners.clear()
        active_options = None
        return server_status()
