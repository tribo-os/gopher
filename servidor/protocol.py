import ipaddress
import re
import socket
import socketserver
from threading import BoundedSemaphore
import time
from urllib.parse import quote

NETWORK_TIMEOUT = 7
MAX_TEXT = 512 * 1024
MAX_MEDIA = 24 * 1024 * 1024
TEXT_EXTENSIONS = {'.md', '.txt', '.gopher'}
MEDIA_TYPES = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg',
}


def hostname(host):
    host = host.strip().lower().strip('[]').removesuffix('.')
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        host = host.encode('idna').decode('ascii')
        if not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', host) or len(host) > 253:
            raise ValueError('Host Gopher inválido.')
    else:
        if not public_address(address):
            raise ValueError('Use a aba Servidor para acessar sua publicação local.')
        host = str(address)
    return host


def public_address(address):
    # Apply the IPv4 policy to mapped addresses and discard multicast/scoped endpoints.
    address = getattr(address, 'ipv4_mapped', None) or address
    return address.is_global and not address.is_multicast and '%' not in str(address)


def fetch(host, port, selector, limit, timeout=NETWORK_TIMEOUT):
    if any(char in selector for char in ('\r', '\n', '\0')) or selector.count('\t') > 1:
        raise ValueError('Seletor Gopher inválido.')
    request = selector.encode('utf-8') + b'\r\n'
    if len(request) > 4096:
        raise ValueError('Seletor Gopher longo demais.')
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    deadline = time.monotonic() + timeout
    last_error = None
    for family, socket_type, proto, _, endpoint in addresses:
        if not public_address(ipaddress.ip_address(endpoint[0])):
            continue
        with socket.socket(family, socket_type, proto) as connection:
            try:
                connection.settimeout(max(0.01, deadline - time.monotonic()))
                connection.connect(endpoint)
            except OSError as error:
                last_error = error
                if time.monotonic() >= deadline:
                    break
                continue
            connection.sendall(request)
            content = bytearray()
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError('O servidor excedeu o tempo de leitura.')
                connection.settimeout(remaining)
                block = connection.recv(65536)
                if not block:
                    return bytes(content)
                content.extend(block)
                if len(content) > limit:
                    raise ValueError('O item excedeu o limite de prévia do Gopher Studio.')
                if limit == MAX_TEXT and content.endswith((b'\n.\r\n', b'\n.\n')):
                    return bytes(content)
    if last_error is not None:
        raise last_error
    raise ValueError('O endereço não resolve para um servidor público.')


def decode_text(data):
    try:
        return data.decode('utf-8')
    except UnicodeDecodeError:
        return data.decode('latin-1')


def text_item(data):
    lines = []
    for line in decode_text(data).splitlines():
        if line == '.':
            break
        lines.append(line[1:] if line.startswith('..') else line)
    return '\n'.join(lines)


def uri(host, port, item_type='1', selector=''):
    address = f'[{host}]' if ':' in host else host
    return f'gopher://{address}:{port}/{item_type}{quote(selector, safe="/:@-._~")}'


def menu(data, default_host, default_port):
    for line in decode_text(data).splitlines()[:2000]:
        if line == '.':
            break
        if not line:
            continue
        kind, fields = line[0], line[1:].split('\t')
        if kind in {'i', '3'} or len(fields) < 4:
            yield {'type': 'i', 'label': fields[0] if kind in {'i', '3'} else line}
            continue
        label, selector, host, port = fields[:4]
        try:
            port = int(port) if port else default_port
        except ValueError:
            continue
        if 1 <= port <= 65535:
            yield {'type': kind, 'label': label, 'host': host or default_host,
                   'port': port, 'selector': selector}


def sniff(data):
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if data.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if data.startswith((b'GIF87a', b'GIF89a')):
        return 'image/gif'
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP':
        return 'image/webp'
    if data[4:8] == b'ftyp':
        return 'image/avif' if data[8:12] in (b'avif', b'avis') else 'video/mp4'
    if data.startswith(b'\x1a\x45\xdf\xa3') and b'webm' in data[:64]:
        return 'video/webm'
    if data.startswith(b'OggS') and b'theora' in data[:256]:
        return 'video/ogg'
    return None


def wire_text(text):
    lines = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    return ('\r\n'.join('.' + line if line.startswith('.') else line for line in lines) + '\r\n.\r\n').encode()


def wire_menu(lines):
    return ('\r\n'.join([*lines, '.']) + '\r\n').encode()


def local_item_type(path):
    if path.suffix.casefold() in TEXT_EXTENSIONS:
        return '0'
    if MEDIA_TYPES.get(path.suffix.casefold(), '').startswith('image/'):
        return 'I'
    return '9'


def local_target(root, selector):
    if any(char in selector for char in ('\r', '\n', '\0', '\t')):
        raise ValueError('Seletor inválido.')
    target = (root / selector.lstrip('/')).resolve()
    if not target.is_relative_to(root) or any(
        part.startswith('.') for part in target.relative_to(root).parts
    ):
        raise ValueError('Seletor fora da publicação.')
    return target


def local_entries(root, directory):
    for item in sorted(directory.iterdir(), key=lambda path: (not path.is_dir(), path.name.casefold()))[:2000]:
        if item.name.startswith('.') or item.is_symlink() or not (item.is_dir() or item.is_file()):
            continue
        selector = '/' + item.relative_to(root).as_posix()
        if any(char in selector for char in '\r\n\t'):
            continue
        kind = '1' if item.is_dir() else local_item_type(item)
        yield {'type': kind, 'label': item.name, 'selector': selector}


class LocalRequest(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(NETWORK_TIMEOUT)
        server = self.server
        try:
            request = self.rfile.readline(4097)
            if not request or len(request) > 4096:
                return
            selector = request.decode('utf-8').rstrip('\r\n')
            target = local_target(server.root, selector)
            if target.is_dir():
                advertised = server.advertise(self.request.getsockname()[0], self.client_address[0])
                self.wfile.write(wire_menu([
                    '{type}{label}\t{selector}'.format(**item) + f'\t{advertised}\t{server.server_address[1]}'
                    for item in local_entries(server.root, target)
                ]))
            elif target.is_file():
                with target.open('rb') as source:
                    if local_item_type(target) == '0':
                        content = source.read(MAX_TEXT + 1)
                        if len(content) > MAX_TEXT:
                            raise ValueError()
                        self.wfile.write(wire_text(decode_text(content)))
                    else:
                        while chunk := source.read(65536):
                            self.wfile.write(chunk)
            else:
                raise ValueError()
        except (OSError, ValueError):
            try:
                self.wfile.write(wire_menu(['3Publicação indisponível.']))
            except OSError:
                pass


class LocalServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, bind, port, root, advertised, *, ipv6=False):
        self.address_family = socket.AF_INET6 if ipv6 else socket.AF_INET
        self.root = root
        self.advertised = advertised
        self.external_address = None
        self.connections = BoundedSemaphore(12)
        super().__init__((bind, port), LocalRequest)

    def server_bind(self):
        if self.address_family == socket.AF_INET6:
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        super().server_bind()

    def advertise(self, local, peer):
        local_address = ipaddress.ip_address(local)
        if local_address.version == 6 or local_address.is_loopback or public_address(local_address):
            return local
        if public_address(ipaddress.ip_address(peer)) and self.external_address:
            return self.external_address
        return self.advertised or local

    def process_request(self, request, address):
        if not self.connections.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except BaseException:
            self.connections.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.connections.release()
