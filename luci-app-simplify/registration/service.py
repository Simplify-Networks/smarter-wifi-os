"""One privileged radio-v1 registration per physical router.

The authenticated host supplies actual, configurable APs and their enrolment
status. No radio identity is accepted from the UI. No network transport,
device credential or hardware writer is enabled by default.
"""
from copy import deepcopy
import ipaddress
import math
import re
import secrets
import sys
import threading
import time
import uuid
from email.utils import parsedate_to_datetime
from functools import lru_cache
from zoneinfo import available_timezones

BASE = 'https://register.simplify.network/os/v1'
AUTH = BASE + '/auth'
CREATE = BASE + '/hotspots'
OS_VERSION = '1.0.3'
DETAILS = {'flow', 'osVersion', 'timezone', 'radios'}
BANDS = ('2.4GHz', '5GHz', '6GHz')
BSSID = re.compile(r'(?:[A-F0-9]{2}:){5}[A-F0-9]{2}')
UUID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
ZERO_UUID = '00000000-0000-0000-0000-000000000000'
OPAQUE = re.compile(r'[A-Za-z0-9_-]{43}')
DEVICE_CREDENTIAL = re.compile(r"(?:sw1_)?[A-Za-z0-9_-]{43}")
LOGIN = re.compile(re.escape(BASE + '/login?ticket=') + OPAQUE.pattern)


def _error(code, **fields):
    return {'ok': False, 'error': code, **fields}


def _identifier(value):
    return isinstance(value, str) and 0 < len(value) <= 512 and value.isprintable() and not any(c.isspace() for c in value)


def is_ui_origin(value):
    """Canonical HTTPS origins for the trusted local password disclosure policy."""
    if not isinstance(value, str):
        return False
    match = re.fullmatch(r'https://([a-z0-9.-]{1,253}|\[[0-9a-f:]{2,39}\])(?::([1-9][0-9]{0,4}))?', value)
    if not match:
        return False
    host, port = match.groups()
    if port and (port == '443' or int(port) > 65535):
        return False
    try:
        if host.startswith('['):
            return str(ipaddress.IPv6Address(host[1:-1])) == host[1:-1]
        # A browser serializes numeric hosts to dotted decimal. Do not accept
        # alternate IPv4 notations, including shortened and hexadecimal forms.
        if re.fullmatch(r'[0-9]+|0x[0-9a-f]*', host.rsplit('.', 1)[-1]):
            return str(ipaddress.IPv4Address(host)) == host
    except ValueError:
        return False
    return all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label)
               for label in host.split('.'))


@lru_cache(maxsize=1)
def _zones():
    return available_timezones() - {'localtime', 'posixrules'}


def _radio(row):
    """Canonical uppercase unicast AP identity."""
    if not isinstance(row, dict):
        return None
    band, mac = row.get('band'), row.get('bssid')
    if (band not in BANDS or not isinstance(mac, str) or not BSSID.fullmatch(mac)
            or int(mac[:2], 16) & 1 or mac == '00:00:00:00:00:00'):
        return None
    return band, mac


def _inventory(records):
    """Map actual APs to local sections. Never derive one address from another."""
    profiles = {}
    for row in records:
        if (row.get('configurable') is not True or row.get('enrolled', True) is not True
                or row.get('independent', True) is not True):
            continue
        radio, profile = _radio(row), row.get('profile')
        if (radio is None or not isinstance(profile, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,96}', profile)
                or profile in profiles.values()
                or any(radio[0] == band or radio[1] == mac for band, mac in profiles)):
            raise ValueError('Ambiguous AP inventory')
        profiles[radio] = profile
    return dict(sorted(profiles.items(), key=lambda item: BANDS.index(item[0][0])))


def validate_details(body):
    """Validate the complete privileged auth body before any transport call."""
    if (not isinstance(body, dict) or body.keys() != DETAILS or body['flow'] != 'radio-v1'
            or body['osVersion'] != OS_VERSION):
        return 'invalid_request'
    if not isinstance(body['timezone'], str) or body['timezone'] not in _zones():
        return 'invalid_timezone'
    radios = body['radios']
    if not isinstance(radios, list) or not 1 <= len(radios) <= len(BANDS):
        return 'invalid_radios'
    bands, macs = set(), set()
    for row in radios:
        key = _radio(row)
        if not key or row.keys() != {'band', 'bssid'} or key[0] in bands or key[1] in macs:
            return 'invalid_radios'
        bands.add(key[0])
        macs.add(key[1])
    return None


def _retry_after(headers, now):
    raw = next((v for k, v in headers.items() if str(k).lower() == 'retry-after'), None)
    if isinstance(raw, (str, int)) and str(raw).isascii():
        raw = str(raw).strip()
        if re.fullmatch(r'[0-9]+', raw):
            # A delay beyond the setup lifetime must expire it, never wrap or shorten it.
            return int(raw) if len(raw) < 10 else 600
        try:
            return max(0, math.ceil(parsedate_to_datetime(raw).timestamp() - now))
        except (ValueError, TypeError, OverflowError, OSError):
            pass
    return 0


def _validate_pair(row, private_fields, paid):
    """Filter a V5 credential pair. Do not echo unrecognised gateway fields."""
    hotspot, ssid = row.get('hotspotId'), row.get('ssid')
    password = row.get('password')
    if (not isinstance(hotspot, str) or not UUID.fullmatch(hotspot)
            or not isinstance(ssid, str) or not isinstance(password, str)
            or not re.fullmatch(r'[ -~]{8,63}', password)
            or any(secret in password or secret == hotspot for secret in private_fields)
            or hotspot == ZERO_UUID):
        return None
    suffix = '@simplify' if paid else '@Simplify'
    match = re.fullmatch(r'(.{1,15})-[A-Z2-9]{7}' + suffix, ssid)
    if (not match or not all(c.isalnum() or c in '.-' for c in match[1])
            or len(ssid.encode('utf-8')) > 32):
        return None
    return {key: row[key] for key in ('hotspotId', 'ssid', 'password')}


def _draft(body, profiles, private_fields):
    """Build a single all-or-nothing draft against the original hardware snapshot."""
    mode, networks = body.get('mode'), body.get('networks')
    price, currency = body.get('price'), body.get('currency')
    access, pricing = body.get('access'), body.get('pricing')
    paid = pricing == 'Paid'
    if (body.get('success') is not True or mode not in ('single', 'separate')
            or access not in ('Public', 'Private') or pricing not in ('Free', 'Paid')
            or not isinstance(currency, str) or not re.fullmatch('[A-Z]{3}', currency)
            or type(price) not in (float, int) or not 0 <= price <= sys.float_info.max or (price > 0) != paid
            or not isinstance(networks, list) or not 1 <= len(networks) <= len(profiles)
            or (mode == 'single') != (len(networks) == 1)):
        return None
    result, selected, hotspots, prefixes, passwords = [], set(), set(), set(), set()
    for network in networks:
        if not isinstance(network, dict):
            return None
        pair = _validate_pair(network, private_fields, paid)
        radios = network.get('radios')
        if (not pair or pair['hotspotId'] in hotspots or pair['ssid'][:-17].lower() in prefixes
                or pair['password'] in passwords
                or not isinstance(radios, list) or not 1 <= len(radios) <= len(profiles)
                or (mode == 'separate' and len(radios) != 1)):
            return None
        hotspots.add(pair['hotspotId'])
        prefixes.add(pair['ssid'][:-17].lower())
        passwords.add(pair['password'])
        targets = []
        for row in radios:
            key = _radio(row)
            if not key or row.keys() != {'band', 'bssid'} or key not in profiles or key in selected:
                return None
            selected.add(key)
            targets.append({'band': key[0], 'bssid': key[1], 'profile': profiles[key]})
        if mode == 'single' and len({target['bssid'].split(':')[4] for target in targets}) != 1:
            return None
        targets.sort(key=lambda row: BANDS.index(row['band']))
        result.append({**pair, 'radios': targets})
    return {'draftId': secrets.token_urlsafe(24), 'mode': mode, 'networks': result,
            'access': access, 'pricing': pricing, 'price': price, 'currency': currency}


class _Setup:
    def __init__(self, session, key, credential, profiles, body, now):
        self.session = session
        self.key = key
        self.credential = credential
        self.profiles = profiles
        self.body = body
        self.ticket = secrets.token_urlsafe(24)
        self.setup_id = None
        self.expires = now + 600
        self.interval = 5
        self.next_post = now
        self.busy = False
        self.uncertain = False
        self.cancelled = threading.Event()
        self.draft = None
        self.reviewed = False
        self.state = 'starting'

    def expired(self, now):
        return self.state in ('starting', 'awaiting') and now >= self.expires

    def timing(self, now):
        return {'interval': self.interval, 'expiresIn': max(0, min(600, math.ceil(self.expires - now))),
                'retryAfter': max(0, math.ceil(self.next_post - now))}

    def clear_secrets(self):
        self.key = self.setup_id = self.credential = self.body = None


class Registration:
    """Trusted, process-local router reference. Only auth and poll can trigger POSTs."""

    def __init__(self, transport=None, credential=None, *, inventory=None, timezone=None,
                 trusted_ui_origins=(), session_valid=None, clock=time.monotonic, wall_clock=time.time,
                 sleep=time.sleep, uuid_factory=uuid.uuid4):
        self._transport = transport
        self._credential = credential
        self._inventory = inventory
        self._timezone = timezone
        self._session_valid = session_valid
        self._trusted_ui_origins = frozenset(v for v in trusted_ui_origins if is_ui_origin(v))
        self._clock = clock
        self._wall_clock = wall_clock
        self._sleep = sleep
        self._uuid = uuid_factory
        self._lock = threading.Lock()
        self._setup = None
        self._invalid_device = False

    def _read_credential(self):
        if self._invalid_device or not self._credential or not self._transport:
            return None
        try:
            value = self._credential()
        except Exception:
            return None
        return value if isinstance(value, str) and DEVICE_CREDENTIAL.fullmatch(value) else None

    def _profiles(self):
        try:
            return _inventory(self._inventory())
        except Exception:
            return {}

    def _authenticated(self, session):
        try:
            return self._session_valid is None or self._session_valid(session) is True
        except Exception:
            return False

    def dispatch(self, session, action, params, *, ui_origin=None):
        """The authenticated host passes session and verified origin independently."""
        try:
            if not _identifier(session) or not isinstance(params, dict):
                return _error('invalid_request')
            if not self._authenticated(session):
                return _error('unauthorized')
            secure = isinstance(ui_origin, str) and ui_origin in self._trusted_ui_origins
            with self._lock:
                task = self._prepare(session, action, params, secure)
                if isinstance(task, dict):
                    return task
                op, url, payload = task
                op.busy = True
            try:
                return self._post(op, url, payload, secure)
            finally:
                with self._lock:
                    op.busy = False
        except Exception:
            return _error('gateway_error')

    def _prepare(self, session, action, args, secure):
        op, now = self._setup, self._clock()
        if op and op.expired(now):
            if op.uncertain:
                # A lost success may already have reserved the whole device.
                op.state = 'recovery_required'
                op.clear_secrets()
            else:
                op = self._setup = None
        if op and op.session != session:
            return {'ok': True, 'state': 'locked'} if action == 'state' else _error('locked')
        if action == 'state' and not args:
            if op:
                if op.state in ('starting', 'awaiting'):
                    if op.cancelled.is_set():
                        # No checks until a user explicitly chooses to recover.
                        return {'ok': True, 'state': 'starting'}
                    return {'ok': True, 'state': op.state, 'ticket': op.ticket, **op.timing(now)}
                return {'ok': True, 'state': op.state}
            if not self._read_credential():
                return {'ok': True, 'state': 'unprovisioned'}
            return {'ok': True, 'state': 'idle' if self._profiles() else 'no_radios'}
        if op and op.state in ('conflict', 'recovery_required'):
            return _error(op.state)
        if op and op.state in ('pending', 'completed'):
            if op.state == 'pending' and ((action == 'resume' and not args)
                                        or (action == 'poll' and args == {'ticket': op.ticket})):
                return self._review(op, secure)
            return _error('already_registered')
        if action == 'resume' and not args:
            return _error('not_registered')
        if action == 'discard':
            if op and args != {'ticket': op.ticket}:
                return _error('stale_setup')
            if op:
                op.cancelled.set()
                if not op.uncertain:
                    self._setup = None
            return {'ok': True, 'state': 'idle'}
        if not ((action == 'auth' and not args) or (action == 'poll' and args.keys() == {'ticket'})):
            return _error('invalid_request')
        credential = self._read_credential()
        if not credential or (op and credential != op.credential):
            return _error('invalid_device')
        if op and op.busy:
            return _error('busy')
        if action == 'auth':
            if not op:
                profiles = self._profiles()
                if not profiles:
                    return _error('no_radios')
                body = {'flow': 'radio-v1', 'osVersion': OS_VERSION, 'timezone': self._timezone(),
                        'radios': [{'band': band, 'bssid': mac} for band, mac in profiles]}
                problem = validate_details(body)
                if problem:
                    return _error(problem)
                key = str(self._uuid())
                if not UUID.fullmatch(key) or key == ZERO_UUID:
                    return _error('provisioning_required')
                op = self._setup = _Setup(session, key, credential, profiles, body, now)
            if op.setup_id:
                op.cancelled.clear()
                return _error('retry_required')
            if now < op.next_post:
                return _error('gateway_unavailable', retryAfter=math.ceil(op.next_post - now))
            return op, AUTH, op.body
        if not op or not op.setup_id:
            return _error('sign_in_required')
        if args['ticket'] != op.ticket:
            return _error('stale_setup')
        if op.cancelled.is_set():
            return _error('cancelled')
        if now < op.next_post:
            return {'ok': True, 'state': 'awaiting', **op.timing(now)}
        return op, CREATE, {'setupId': op.setup_id}

    def _post(self, op, url, payload, secure):
        headers = {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + op.credential,
                   'Idempotency-Key': op.key}
        for attempt in range(4):
            with self._lock:
                if op is not self._setup:
                    return _error('stale_setup')
                if op.cancelled.is_set() or not self._authenticated(op.session):
                    return _error('cancelled')
                now = self._clock()
                if op.expired(now) or op.state == 'recovery_required':
                    return _error('sign_in_required')
                if self._read_credential() != op.credential:
                    return _error('invalid_device')
                if not op.uncertain and self._profiles() != op.profiles:
                    return _error('radios_changed')
                if url == CREATE:
                    op.next_post = now + op.interval
                    # Until a definitive answer arrives we cannot safely discard
                    # and issue a fresh UUID, even if cancellation races this POST.
                    op.uncertain = True
            try:
                status, body, response_headers = self._transport(url, headers.copy(), deepcopy(payload))
            except (ConnectionError, TimeoutError):
                status, body, response_headers = 503, {}, {}
            with self._lock:
                if op is not self._setup:
                    return _error('stale_setup')
                now = self._clock()
                if op.expired(now) or op.state == 'recovery_required':
                    return _error('sign_in_required')
                retry = _retry_after(response_headers or {}, self._wall_clock())
                if url == CREATE:
                    op.next_post = now + max(op.interval, retry)
                cancelled = op.cancelled.is_set() or not self._authenticated(op.session)
                if status not in (429, 502, 503, 504):
                    result = self._reply(op, url, status, body if isinstance(body, dict) else {},
                                         retry, now, secure and not cancelled)
                    if cancelled:
                        # Retain any accepted registration privately. A definitive
                        # pending response means no registration reached the server.
                        if op.state in ('starting', 'awaiting') and not op.uncertain:
                            self._setup = None
                        return _error('cancelled')
                    return result
                delay = max(op.interval, 5 * 2 ** attempt, retry)
                op.next_post = now + delay
                if cancelled:
                    return _error('cancelled')
                if attempt == 3:
                    return _error('gateway_unavailable', retryAfter=delay)
                remaining = op.expires - now
            pause = op.cancelled.wait if self._sleep is time.sleep else self._sleep
            pause(min(delay, remaining))

    def _reply(self, op, url, status, body, retry, now, secure):
        if status not in (200, 201, 202):
            reason = body.get('error')
            if status == 401 and reason == 'invalid_device':
                self._invalid_device = True
                self._setup = None
                return _error('invalid_device')
            if ((status == 401 and reason == 'sign_in_required')
                    or (status == 403 and reason in ('access_denied', 'radio_not_authorised'))
                    or (status == 422 and reason in ('incompatible_radios', 'pricing_unavailable'))):
                self._setup = None
                return _error(reason)
            if status in (403, 409):
                op.clear_secrets()
                op.state = 'conflict'
                return _error('conflict')
            return _error('gateway_error')
        if url == AUTH:
            setup_id, link = body.get('setupId'), body.get('loginUrl')
            if (status != 201 or not isinstance(setup_id, str) or not OPAQUE.fullmatch(setup_id)
                    or setup_id == op.credential or body.get('expiresIn') != 600 or body.get('interval') != 5):
                return _error('invalid_gateway_response')
            if (not isinstance(link, str) or not LOGIN.fullmatch(link)
                    or any(secret in link for secret in (op.credential, setup_id, op.key))):
                return _error('invalid_login_url')
            op.setup_id, op.state, op.next_post = setup_id, 'awaiting', now + max(5, retry)
            return {'ok': True, 'loginUrl': link, 'ticket': op.ticket, **op.timing(now)}
        if status == 202:
            interval, ttl = body.get('interval'), body.get('expiresIn')
            if (body.get('status') != 'authorization_pending' or type(interval) is not int
                    or interval < 5 or type(ttl) is not int or ttl <= 0):
                return _error('invalid_gateway_response')
            op.expires = min(op.expires, now + min(ttl, 600))
            op.interval = interval
            op.next_post = now + min(600, max(interval, retry))
            op.uncertain = False
            return {'ok': True, 'state': 'awaiting', **op.timing(now)}
        draft = _draft(body, op.profiles, (op.credential, op.setup_id, op.key, op.ticket))
        if not draft:
            return _error('invalid_gateway_response')
        op.clear_secrets()
        op.draft, op.state = draft, 'pending'
        return self._review(op, secure)

    def _matching(self, op):
        return op.profiles == self._profiles()

    def _review(self, op, secure):
        if not self._authenticated(op.session):
            return _error('unauthorized')
        if not self._matching(op):
            return _error('radios_changed')
        fields = deepcopy(op.draft)
        if secure:
            op.reviewed = True
        else:
            for network in fields['networks']:
                del network['password']
                network['passwordMasked'] = True
        return {'ok': True, 'state': 'pending', **fields}

    def save(self, session, draft_id, adapter):
        """Host-only after secure reconnection review and explicit Save & Apply.

        The adapter owns locking of physical configuration across this transaction.
        It must snapshot every selected configuration before writing anything.
        """
        with self._lock:
            op = self._setup
            if not self._authenticated(session):
                return _error('unauthorized')
            if (not op or op.session != session or op.state != 'pending'
                    or op.draft['draftId'] != draft_id):
                return _error('not_registered')
            if not op.reviewed:
                return _error('reconnect_required')
            if op.busy:
                return _error('busy')
            if not self._matching(op):
                return _error('radios_changed')
            targets = [{**radio, 'ssid': net['ssid'], 'password': net['password']}
                       for net in op.draft['networks'] for radio in net['radios']]
            op.busy = True
        writing = False
        try:
            try:
                snapshot = adapter.snapshot(deepcopy(targets))
                if snapshot is None or snapshot is False:
                    return _error('snapshot_failed')
                if not self._authenticated(session):
                    return _error('unauthorized')
                if not self._matching(op):
                    return _error('radios_changed')
                writing = True
                applied = (adapter.apply(deepcopy(targets)) is True
                           and adapter.verify(deepcopy(targets)) is True and self._matching(op)
                           and self._authenticated(session))
            except Exception:
                applied = False
            if not applied:
                if not writing:
                    return _error('snapshot_failed')
                try:
                    if adapter.rollback(snapshot) is True:
                        return _error('apply_failed')
                except Exception:
                    pass
                return _error('rollback_failed')
            with self._lock:
                op.draft = op.ticket = None
                op.state = 'completed'
                return {'ok': True, 'state': op.state}
        finally:
            with self._lock:
                op.busy = False
