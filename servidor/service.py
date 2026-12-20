"""Gopher listener launched by the Tribo OS service manager."""
import fcntl
import json
import os
from pathlib import Path
import signal
import socket
import sys
from threading import Event, Thread
import time

# In isolated mode the script's own package directory is not on sys.path.
if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from servidor import network, protocol, service_state, storage

APP_ROOT = Path('/usr/tribo/apps/tribo-os--1674dbeb56804857a502a896ef9aea18')


class Publisher:
    def __init__(self, settings):
        self.settings = settings
        self.listeners = {}
        self.public_checks = []
        self.checked_at = None
        self.shutdown = Event()

    def status(self):
        port = self.settings['port']
        local = '127.0.0.1' if 4 in self.listeners else '::1'
        routes = self.routes()
        hosts = list(dict.fromkeys(str(host) for host in [self.settings['host'], *routes.values()] if host))
        v6 = routes.get(6)
        return {**self.settings, 'running': True, 'local_uri': protocol.uri(local, port),
                'lan_hosts': hosts, 'lan_uris': [protocol.uri(host, port) for host in hosts],
                'ipv6_candidate': protocol.uri(str(v6), port) if v6 and protocol.public_address(v6) else None,
                'public_checks': self.public_checks}

    def routes(self):
        return {version: network.routed_address(version) for version in self.listeners} if self.settings['lan'] else {}

    def start(self):
        root = storage.PUBLICATION_ROOT.resolve(strict=True)
        port, lan = self.settings['port'], self.settings['lan']
        if not isinstance(port, int) or not 1024 <= port <= 65535:
            raise ValueError('Porta inválida na configuração do servidor.')
        errors = []
        for version, bind in ((4, '0.0.0.0' if lan else '127.0.0.1'), (6, '::' if lan else '::1')):
            try:
                instance = protocol.LocalServer(bind, port, root, self.settings['host'], ipv6=version == 6)
            except OSError as error:
                errors.append(f'IPv{version}: {error.strerror or error}')
                continue
            worker = Thread(target=instance.serve_forever, daemon=True)
            try:
                worker.start()
            except BaseException:
                instance.server_close()
                raise
            self.listeners[version] = (instance, worker)
        if not self.listeners:
            raise OSError(f'Não foi possível abrir a porta {port}. ' + ' / '.join(errors))

    def check(self):
        if not self.settings['lan']:
            return {'error': 'Ative o acesso pela rede antes da verificação.'}
        if self.checked_at is None or time.monotonic() - self.checked_at >= 20:
            self.checked_at = time.monotonic()
            self.public_checks = network.check_external_port(self.settings['port'], self.routes())
            for result in self.public_checks:
                if result['version'] == 4 and 4 in self.listeners:
                    self.listeners[4][0].external_address = result.get('address') if result['state'] == 'open' else None
        return self.status()

    def run(self):
        path = service_state.data_path(service_state.SOCKET)
        installed = Path(__file__).is_relative_to(APP_ROOT.parent)
        path.unlink(missing_ok=True)
        try:
            self.start()
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as control:
                control.bind(str(path))
                path.chmod(0o600)
                control.listen(4)
                control.settimeout(0.5)
                while not self.shutdown.is_set():
                    if not service_state.options()['enabled'] or (installed and not APP_ROOT.exists()):
                        break
                    try:
                        client, _ = control.accept()
                    except TimeoutError:
                        continue
                    with client:
                        try:
                            client.settimeout(1)
                            with client.makefile('rb') as stream:
                                action = stream.readline(32).strip()
                            if action == b'stop':
                                self.shutdown.set()
                                result = {'running': False}
                            elif action == b'check':
                                result = self.check()
                            elif action == b'status':
                                result = self.status()
                            else:
                                result = {'error': 'Comando inválido.'}
                            client.sendall(json.dumps(result).encode() + b'\n')
                        except OSError:
                            continue
        finally:
            for instance, worker in self.listeners.values():
                instance.shutdown()
                instance.server_close()
                worker.join()
            path.unlink(missing_ok=True)


def main():
    if os.geteuid() == 0:
        raise SystemExit('Execute o serviço com uma conta sem privilégios.')
    if not service_state.options()['enabled']:
        return
    with service_state.data_path('servidor.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        settings = service_state.options()
        if not settings['enabled']:
            return
        instance = Publisher(settings)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: instance.shutdown.set())
        try:
            service_state.data_path(service_state.ERROR).unlink(missing_ok=True)
            instance.run()
        except (OSError, ValueError) as error:
            service_state.write(service_state.ERROR, {'message': str(error)})
            raise


if __name__ == '__main__':
    main()
