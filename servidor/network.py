"""Discovery and opt-in TCP reachability checks for the running publication."""
from concurrent.futures import ThreadPoolExecutor
import ipaddress
import json
import socket
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

from servidor.protocol import public_address, uri

IPV4_DISCOVERY = 'https://api.ipify.org'
PORT_CHECK = 'https://www.mtrxtools.com/api/v1/port-check'


def routed_address(version):
    family, destination = ((socket.AF_INET, '1.1.1.1') if version == 4
                           else (socket.AF_INET6, '2606:4700:4700::1111'))
    try:
        # Connecting a UDP socket selects a local route without sending traffic.
        with socket.socket(family, socket.SOCK_DGRAM) as route:
            route.connect((destination, 443))
            selected = ipaddress.ip_address(route.getsockname()[0])
    except (OSError, ValueError):
        return None
    if selected.is_loopback or selected.is_link_local or selected.is_unspecified:
        return None
    return selected


def https_read(url, timeout):
    opener = build_opener(ProxyHandler({}))
    request = Request(url, headers={'User-Agent': 'Tribo-Gopher-Studio/0.1.4'})
    with opener.open(request, timeout=timeout) as response:
        data = response.read(32769)
    if len(data) > 32768:
        raise ValueError('Resposta externa longa demais.')
    return data


def external_check(version, port, route):
    if route is None or (version == 6 and not public_address(route)):
        return {'version': version, 'state': 'no-address'}
    try:
        public = ipaddress.ip_address(https_read(IPV4_DISCOVERY, 4).decode().strip()) if version == 4 else route
        if public.version != version or not public_address(public):
            return {'version': version, 'state': 'no-address'}
    except (OSError, ValueError):
        return {'version': version, 'state': 'unavailable'}

    address = str(public)
    params = urlencode({'q': address, 'ports': port})
    result = {'version': version, 'state': 'unavailable', 'address': address, 'uri': uri(address, port)}
    try:
        payload = json.loads(https_read(PORT_CHECK + '?' + params, 6))
        ports = payload.get('data', {}).get('ports', []) if payload.get('ok') else []
        state = next((item.get('state') for item in ports if str(item.get('port')) == str(port)), None)
    except (OSError, ValueError, AttributeError, TypeError):
        return result
    if state in {'open', 'closed', 'filtered'}:
        result['state'] = state
    return result


def check_external_port(port, routes):
    # Exactly the two address families on this machine and the current listener's port.
    with ThreadPoolExecutor(max_workers=2) as executor:
        tasks = [executor.submit(external_check, version, port, routes.get(version)) for version in (4, 6)]
        return [task.result() for task in tasks]
