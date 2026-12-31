"""Dormant deployment adapters. No demo or firmware entry point imports this file.

Only a trusted server bootstrap can opt in and supply a private provisioning path.
Never pass a browser flag, file name, URL, proxy, trust store or client key here.
"""
import http.client
import json
import os
import re
import ssl
import stat

from .service import AUTH, CREATE, DETAILS, DEVICE_CREDENTIAL, OPAQUE, OS_VERSION, UUID, ZERO_UUID, validate_details

_HOST = 'register.simplify.network'
_PATHS = {
    AUTH: ('/os/v1/auth', DETAILS),
    CREATE: ('/os/v1/hotspots', {'setupId'}),
}
_HEADERS = {'Content-Type', 'Authorization', 'Idempotency-Key'}
_LIMIT = 16 * 1024


def verified_post(url, headers, payload, *, enabled=False):
    """Dormant direct HTTPS POST, restricted to the two gateway contracts."""
    if enabled is not True:
        raise PermissionError('Registration transport is disabled')
    target = _PATHS.get(url)
    if (not target or set(headers) != _HEADERS or set(payload) != target[1]
            or not all(isinstance(v, str) for v in headers.values())
            or headers['Content-Type'] != 'application/json'
            or not re.fullmatch('Bearer ' + DEVICE_CREDENTIAL.pattern, headers['Authorization'])
            or not UUID.fullmatch(headers['Idempotency-Key'])
            or headers['Idempotency-Key'] == ZERO_UUID
            or (url == AUTH and (payload['osVersion'] != OS_VERSION or validate_details(payload)))
            or (url == CREATE and (not isinstance(payload['setupId'], str)
                                   or not OPAQUE.fullmatch(payload['setupId'])))):
        raise ValueError('Invalid gateway request')
    data = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode('utf-8')
    if len(data) > _LIMIT:
        raise ValueError('Invalid gateway request')
    # PROTOCOL_TLS_CLIENT enables SNI, hostname checks and mandatory chain validation.
    # Build directly so SSLKEYLOGFILE cannot cause TLS secrets to be written.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs(ssl.Purpose.SERVER_AUTH)
    if not context.check_hostname or context.verify_mode != ssl.CERT_REQUIRED:
        raise PermissionError('TLS verification is required')
    conn = http.client.HTTPSConnection(_HOST, 443, timeout=8, context=context)
    try:
        conn.set_debuglevel(0)
        conn.request('POST', target[0], body=data, headers=headers)
        response = conn.getresponse()
        status = response.status
        if 300 <= status < 400:
            raise ConnectionError('Gateway redirect refused')
        wait = response.getheader('Retry-After')
        reply_headers = {'Retry-After': wait} if wait else {}
        body = {}
        if (status not in (429, 502, 503, 504)
                and response.getheader('Content-Type', '').split(';')[0].strip().lower() == 'application/json'):
            raw = response.read(_LIMIT + 1)
            if len(raw) <= _LIMIT:
                try:
                    obj = json.loads(raw.decode('utf-8'))
                    if isinstance(obj, dict):
                        body = obj
                except (ValueError, RecursionError):
                    # Treat a truncated JSON response as a lost reply. The
                    # core retries with the same request and idempotency key.
                    raise ConnectionError('Malformed gateway JSON') from None
        # Preserve even a bodyless 429/503 so the core can respect the retry policy.
        return status, body, reply_headers
    except TimeoutError:
        raise TimeoutError('Gateway timeout') from None
    except (OSError, http.client.HTTPException):
        raise ConnectionError('Gateway connection failed') from None
    finally:
        conn.close()


def read_device_credential(path=None, *, enabled=False):
    """Read one separately provisioned, root-only secret on a Linux router.

    The trusted caller fixes the absolute path outside firmware and backup trees.
    Refuse symlinks in any component. Anchor every lookup to its checked directory.
    """
    if enabled is not True or not isinstance(path, str) or not path.startswith('/'):
        return None
    parts = path[1:].split('/')
    if len(parts) < 2 or any(x in ('', '.', '..') for x in parts):
        return None
    fd = None
    try:
        flags = os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK
        for part in ['/'] + parts[:-1]:
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=fd)
            if fd is not None:
                os.close(fd)
            fd = child
            directory = os.fstat(fd)
            if directory.st_uid != 0 or directory.st_mode & 0o022:
                return None
        if directory.st_mode & 0o077:
            return None
        info = os.stat(parts[-1], dir_fd=fd, follow_symlinks=False)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) not in (0o400, 0o600) or not 1 <= info.st_size <= 4096):
            return None
        with os.fdopen(os.open(parts[-1], flags | os.O_NOCTTY, dir_fd=fd), 'rb') as stream:
            if os.fstat(stream.fileno()) != info:
                return None
            raw = stream.read(4097)
        if len(raw) != info.st_size:
            return None
        value = raw.removesuffix(b'\n')
        credential = value.decode('ascii')
        return credential if DEVICE_CREDENTIAL.fullmatch(credential) else None
    except (AttributeError, NotImplementedError, OSError, ValueError):
        return None
    finally:
        if fd is not None:
            os.close(fd)
