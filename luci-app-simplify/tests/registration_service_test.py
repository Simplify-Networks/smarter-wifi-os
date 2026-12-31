"""Offline radio-v1 contract tests. All timings, accounts and radios are fictional."""
import contextlib
from copy import deepcopy
import io
import math
from pathlib import Path
import sys
import threading
import unittest
import uuid
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from registration.service import Registration

BASE = 'https://register.simplify.network/os/v1'
UI = 'https://router.test:8443'
DEVICE = 'D' * 43
ID = '550e8400-e29b-41d4-a716-446655440000'
URL = BASE + '/login?ticket=' + 'T' * 43
AUTH = {'setupId': 'S' * 43, 'loginUrl': URL, 'expiresIn': 600, 'interval': 5}
OK = 201, AUTH, {}
ZONE = 'Asia/Kuala_Lumpur'
LOW = {'band': '2.4GHz', 'bssid': '02:AC:15:A1:2C:20'}
HIGH = {'band': '5GHz', 'bssid': '02:AC:15:B2:2C:59'}
SIX = {'band': '6GHz', 'bssid': '02:AC:15:B2:2C:60'}
DETAILS = {'flow': 'radio-v1', 'timezone': ZONE, 'osVersion': '1.0.3', 'radios': [LOW, HIGH]}
PENDING = {'status': 'authorization_pending', 'interval': 5, 'expiresIn': 595}
PAIR = {'hotspotId': '550e8400-e29b-41d4-a716-446655440123', 'ssid': 'Home-ABC234Z@Simplify',
        'password': ' example pass '}
OTHER = {'hotspotId': '550e8400-e29b-41d4-a716-446655440456', 'ssid': 'Café-ZXC987Y@Simplify',
         'password': 'other pass'}
PUBLIC = {'success': True, 'access': 'Public', 'pricing': 'Free', 'price': 0, 'currency': 'MYR'}
SHARED = {**PUBLIC, 'mode': 'single', 'networks': [{**PAIR, 'radios': [HIGH, LOW]}]}
SEPARATE = {**PUBLIC, 'mode': 'separate', 'networks': [
    {**OTHER, 'radios': [HIGH]}, {**PAIR, 'radios': [LOW]}]}
CREATED = (201, SHARED, {})
RECOVERED = (200, SHARED, {})
APS = [{**r, 'profile': p, 'configurable': True, 'enrolled': True}
       for r, p in [(LOW, 'main-24'), (HIGH, 'main-5'), (SIX, 'main-6')]]


class Wireless:
    def __init__(self, fail=None):
        self.live = {row['profile']: ('Original ' + row['band'], 'previous pass') for row in APS}
        self.fail = fail
        self.calls = []

    def snapshot(self, rows):
        self.calls.append('snapshot')
        if self.fail == 'snapshot':
            raise RuntimeError
        return {r['profile']: self.live[r['profile']] for r in rows}

    def apply(self, rows):
        self.calls.append('apply')
        for row in rows:
            self.live[row['profile']] = row['ssid'], row['password']
            if self.fail == 'partial' and row is rows[1]:
                raise ValueError(row['password'])
        return True

    def verify(self, rows):
        self.calls.append('verify')
        return self.fail not in ('verify', 'rollback') and all(
            self.live[r['profile']] == (r['ssid'], r['password']) for r in rows)

    def rollback(self, snapshot):
        self.calls.append('rollback')
        if self.fail == 'rollback':
            return False
        self.live.update(snapshot)
        return True


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.now = 1000
        self.radios = deepcopy(APS[:2])
        self.replies = []
        self.send = Mock(side_effect=self.replies)
        self.pause = Mock(side_effect=self.advance)
        self.factory = Mock(side_effect=(uuid.UUID(int=uuid.UUID(ID).int+i) for i in range(1000)))
        self.device = Mock(return_value=DEVICE)
        self.timezone = Mock(return_value=ZONE)
        self.reset_service()

    def reset_service(self, origin=UI):
        self.service = Registration(self.send, self.device, inventory=lambda: self.radios,
                                    timezone=self.timezone, trusted_ui_origins=[origin],
                                    clock=lambda: self.now, wall_clock=lambda: self.now,
                                    sleep=self.pause, uuid_factory=self.factory)

    def advance(self, seconds):
        self.now += seconds

    def call(self, action, origin=UI, **data):
        return self.service.dispatch('session-1', action, data, ui_origin=origin)

    def start(self):
        self.replies.append(OK)
        result = self.call('auth')
        self.ticket = result.pop('ticket')
        self.assertEqual(result, {'ok': True, 'loginUrl': URL, 'interval': 5, 'expiresIn': 600, 'retryAfter': 5})
        self.assertNotIn(self.ticket, (AUTH['setupId'], DEVICE, ID, 'T' * 43))
        return self.ticket

    def poll(self, reply=CREATED, *, delay=5, origin=UI):
        self.advance(delay)
        self.replies.append(reply)
        return self.call('poll', ticket=self.ticket, origin=origin)

    def test_single_sign_in_and_exact_post_contract(self):
        self.assertEqual(self.call('state')['state'], 'idle')
        self.send.assert_not_called()
        self.start()
        self.assertEqual(self.call('auth')['error'], 'retry_required')
        self.assertEqual(self.call('state'), {'ok': True, 'state': 'awaiting', 'ticket': self.ticket,
                                               'interval': 5, 'expiresIn': 600, 'retryAfter': 5})
        result = self.poll()
        headers = {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + DEVICE, 'Idempotency-Key': ID}
        self.assertEqual([x.args for x in self.send.call_args_list], [
            (BASE + '/auth', headers, DETAILS),
            (BASE + '/hotspots', headers, {'setupId': AUTH['setupId']})])
        self.assertEqual(result['state'], 'pending')
        self.assertEqual(result['mode'], 'single')
        self.assertEqual(result['networks'], [{**PAIR, 'radios': [
            {**LOW, 'profile': 'main-24'}, {**HIGH, 'profile': 'main-5'}]}])
        self.assertEqual(self.call('poll', ticket=self.ticket), result)
        self.assertEqual(self.call('state'), {'ok': True, 'state': 'pending'})
        self.assertEqual(self.call('resume'), result)
        self.assertEqual(self.send.call_count, 2)
        self.factory.assert_called_once_with()
        for secret in (ID, DEVICE, AUTH['setupId'], URL):
            self.assertNotIn(secret, str(result))
        self.assertIsNone(self.service._setup.key)
        self.assertIsNone(self.service._setup.credential)
        self.assertIsNone(self.service._setup.setup_id)

    def test_no_inputs_from_ui_for_auth_and_no_gateway_on_manual_path(self):
        for key in ('mac', 'bssid', 'profile', 'device', 'osVersion', 'password', 'setupId', 'code',
                    'ssid', 'wifiName', 'pricing', 'price', 'country', 'latitude', 'longitude', 'access',
                    'timezone', 'radios', 'flow', 'callbackState', 'callbackOrigin', 'returnUrl'):
            self.assertEqual(self.call('auth', **{key: 'rejected'})['error'], 'invalid_request')
        for action in ('create', 'kept', 'approve', 'login', 'save', 'apply'):
            self.assertFalse(self.call(action)['ok'])
        self.assertFalse(self.call('poll', code='1234567890')['ok'])
        self.call('state')
        self.send.assert_not_called()

    def test_missing_provisioning_and_rejected_device(self):
        self.assertEqual(Registration().dispatch('session', 'state', {})['state'], 'unprovisioned')
        for value in [None, '', 'bad\r\nOrigin: example', 'blank token', 'D' * 42, '-' * 44, '+' * 43]:
            self.device.return_value = value
            self.assertEqual(self.call('state')['state'], 'unprovisioned')
            self.assertEqual(self.call('auth')['error'], 'invalid_device')
        self.device.return_value = DEVICE
        self.factory.side_effect = ['malformed', ID.upper(), str(uuid.UUID(int=0)), ID]
        for _ in range(3):
            self.assertFalse(self.call('auth')['ok'])
        self.send.assert_not_called()
        self.replies.append((401, {'error': 'invalid_device'}, {}))
        self.assertEqual(self.call('auth')['error'], 'invalid_device')
        self.assertEqual(self.call('state')['state'], 'unprovisioned')
        self.assertFalse(self.call('auth')['ok'])
        self.assertEqual(self.send.call_count, 1)

    def test_no_assumed_6ghz_or_unenrolled_radios(self):
        for field in ('configurable', 'enrolled', 'independent'):
            self.reset_service()
            self.radios = deepcopy(APS)
            self.radios[2][field] = False
            self.start()
            self.assertEqual(self.send.call_args.args[2], DETAILS)
        self.reset_service()
        self.radios = deepcopy(APS)
        self.start()
        self.assertEqual(self.send.call_args.args[2]['radios'], [LOW, HIGH, SIX])
        draft = self.poll((200, {**SHARED, 'networks': [{**PAIR, 'radios': [SIX]}]}, {}))
        self.assertEqual(draft['networks'][0]['radios'][0]['profile'], 'main-6')

    def test_smart_connect_group_cannot_be_split_implicitly(self):
        self.radios = [dict(row, independent=False) for row in APS[:2]]
        self.assertEqual(self.call('state')['state'], 'no_radios')
        self.assertEqual(self.call('auth')['error'], 'no_radios')
        self.send.assert_not_called()

    def test_invalid_inventory_rejected_before_gateway(self):
        for bad in [LOW['bssid'].lower(), '', 'FF:FF:FF:FF:FF:FF', '00:00:00:00:00:00', '01:AC:15:B2:2C:59', 'bad', None,
                    'A2:AC:15:B2:2C:59\n', 'A2:AC:15:B2:2C', [1, 2]]:
            self.radios = [{**APS[0], 'bssid': bad}]
            self.assertEqual(self.call('auth')['error'], 'no_radios')
        for bad in [[], [APS[0], APS[0]], [{**APS[0], 'band': '7GHz'}], [{'band': '2.4GHz'}],
                    [APS[0], {**APS[1], 'bssid': LOW['bssid']}], [APS[0], {**APS[1], 'profile': 'main-24'}]]:
            self.radios = bad
            self.assertEqual(self.call('auth')['error'], 'no_radios')
        self.radios = APS
        for zone in ('Asia/Imaginary', 'ZZZ', None, {}, '../tmp'):
            self.timezone.return_value = zone
            self.assertEqual(self.call('auth')['error'], 'invalid_timezone')
        self.send.assert_not_called()

    def test_original_device_and_bssid_must_stay_current(self):
        self.start()
        self.advance(5)
        self.device.return_value = 'A' * 43
        self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'invalid_device')
        self.device.return_value = DEVICE
        self.radios[0]['bssid'] = '02:AC:15:A1:3C:10'
        self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'radios_changed')
        self.assertEqual(self.send.call_count, 1)

    def test_strict_login_url_and_setup_shape(self):
        for bad in [URL.replace('https', 'http'), BASE + '/login/', BASE + '/login', BASE + '/login?ticket=short',
                    BASE + '/login?ticket=' + DEVICE, BASE + '/login?ticket=' + AUTH['setupId'],
                    BASE + '/login?ticket=' + ID + 'A' * 7, URL[:-1], URL + 'X', URL + '#fragment',
                    URL + '&ticket=' + 't' * 43, URL + '&x=y', URL[:-1] + '%54', URL + '\n',
                    URL.replace('https://', 'https://bad@'), URL.replace('.network', '.network:443'),
                    URL.replace('.network', '.network.evil'), URL.replace('.network', '.network@evil'),
                    URL.replace('.network', '.network.'), None]:
            self.replies.append((201, {**AUTH, 'loginUrl': bad}, {}))
            self.assertEqual(self.call('auth')['error'], 'invalid_login_url')
        for bad in ({'setupId': ''}, {'setupId': 'x' * 44}, {'expiresIn': 599}, {'expiresIn': 601},
                    {'interval': 4}, {'interval': 6}, {'expiresIn': True}):
            self.replies.append((201, {**AUTH, **bad}, {}))
            self.assertEqual(self.call('auth')['error'], 'invalid_gateway_response')
        for status in (200, 202):
            self.replies.append((status, AUTH, {}))
            self.assertEqual(self.call('auth')['error'], 'invalid_gateway_response')

    def test_cancellation_stale_results_session_isolation_and_conflict(self):
        first = self.start()
        for action in ('state', 'auth', 'poll', 'resume', 'discard'):
            result = self.service.dispatch('session-2', action, {})
            self.assertEqual(result.get('state', result.get('error')), 'locked')
            self.assertEqual(len(result), 2)
        self.assertEqual(self.call('discard', ticket=first)['state'], 'idle')
        self.assertFalse(self.call('poll', ticket=first)['ok'])
        second = self.start()
        self.assertNotEqual(first, second)
        self.assertNotEqual(self.send.call_args_list[0].args[1], self.send.call_args_list[1].args[1])
        self.assertEqual(self.call('poll', ticket=first)['error'], 'stale_setup')
        self.assertEqual(self.call('discard', ticket=first)['error'], 'stale_setup')
        self.assertEqual(self.poll((409, {}, {}))['error'], 'conflict')
        self.assertEqual(self.call('state')['state'], 'conflict')
        self.assertFalse(self.call('resume')['ok'])
        self.assertFalse(self.call('auth')['ok'])
        self.assertFalse(self.call('discard', ticket=second)['ok'])
        self.assertEqual(self.send.call_count, 3)

    def test_202_during_entire_wizard_and_deadline(self):
        self.start()
        self.advance(4.8)
        self.assertEqual(self.call('poll', ticket=self.ticket)['retryAfter'], 1)
        self.assertEqual(self.send.call_count, 1)
        result = self.poll((202, {**PENDING, 'interval': 7, 'expiresIn': 80}, {'rEtRy-AfTeR': '12'}), delay=.2)
        self.assertEqual(result, {'ok': True, 'state': 'awaiting', 'interval': 7, 'expiresIn': 80,
                                  'retryAfter': 12})
        self.advance(11)
        self.assertEqual(self.call('poll', ticket=self.ticket)['retryAfter'], 1)
        self.assertEqual(self.send.call_count, 2)
        result = self.poll((202, {**PENDING, 'interval': 8}, {'Retry-After': '2'}), delay=1)
        self.assertEqual(result['retryAfter'], 8)
        self.assertEqual(result['expiresIn'], 68)
        self.advance(68)
        self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'sign_in_required')
        self.assertEqual(self.send.call_count, 3)
        self.assertEqual(self.call('state')['state'], 'idle')

    def test_invalid_pending_cannot_bypass_minimum(self):
        for bad in [{'interval': 4}, {'interval': True}, {'status': 'pending'}, {'expiresIn': 0},
                    {'expiresIn': 30.5}, {'expiresIn': '100'}, {'interval': None}]:
            self.reset_service()
            self.start()
            self.assertEqual(self.poll((202, {**PENDING, **bad}, {}))['error'], 'invalid_gateway_response')
            self.assertEqual(self.call('poll', ticket=self.ticket)['retryAfter'], 5)

    def test_retries_and_lost_reply_recover_identical_request(self):
        self.replies.extend([TimeoutError(), (429, {}, {'Retry-After': '15'}), (502, {}, {}), OK,
                             ConnectionError(), (503, {}, {}), (504, {}, {}), RECOVERED])
        result = self.call('auth')
        self.assertEqual(result['expiresIn'], 560)
        self.advance(5)
        self.assertEqual(self.call('poll', ticket=result['ticket'])['state'], 'pending')
        self.assertEqual([x.args[0] for x in self.pause.call_args_list], [5, 15, 20, 5, 10, 20])
        calls = self.send.call_args_list
        self.assertEqual(calls[:4], [calls[0]] * 4)
        self.assertEqual(calls[4:], [calls[4]] * 4)
        self.assertEqual(calls[0].args[1], calls[4].args[1])
        self.factory.assert_called_once_with()

    def test_exhausted_and_expired_backoff(self):
        self.start()
        self.advance(5)
        self.replies.extend([TimeoutError()] * 4)
        self.assertEqual(self.call('poll', ticket=self.ticket),
                         {'ok': False, 'error': 'gateway_unavailable', 'retryAfter': 40})
        self.assertTrue(self.call('discard', ticket=self.ticket)['ok'])
        self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'cancelled')
        self.assertEqual(self.call('state')['state'], 'starting')
        self.assertEqual(self.call('auth')['error'], 'retry_required')
        self.assertEqual(self.poll(RECOVERED, delay=40)['state'], 'pending')
        self.assertEqual(self.send.call_args_list[1:], [self.send.call_args_list[1]] * 5)
        self.reset_service()
        self.start()
        self.assertEqual(self.poll((429, {}, {'Retry-After': '601'}))['error'], 'sign_in_required')
        self.pause.assert_called_with(595)
        self.assertEqual(self.send.call_count, 8)

    def test_late_response_cannot_bypass_expiry_and_register_again(self):
        self.start()
        self.advance(5)
        def late(*args):
            self.advance(595)
            return CREATED
        self.send.side_effect = late
        self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'sign_in_required')
        self.assertEqual(self.call('state')['state'], 'recovery_required')
        self.assertEqual(self.call('auth')['error'], 'recovery_required')
        self.assertFalse(self.call('discard', ticket=self.ticket)['ok'])
        self.assertFalse(self.call('resume')['ok'])
        self.assertEqual(self.send.call_count, 2)

    def test_inflight_poll_blocks_competing_saves_and_reregistration(self):
        self.start()
        self.advance(5)
        ready, release, results = threading.Event(), threading.Event(), []
        def wait(*args):
            ready.set()
            release.wait(3)
            return CREATED
        self.send.side_effect = wait
        worker = threading.Thread(target=lambda: results.append(self.call('poll', ticket=self.ticket)))
        worker.start()
        try:
            self.assertTrue(ready.wait(2))
            self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'busy')
            self.assertTrue(self.call('discard', ticket=self.ticket)['ok'])
            self.assertFalse(self.call('auth')['ok'])
        finally:
            release.set()
            worker.join(3)
        self.assertEqual(results[0], {'ok': False, 'error': 'cancelled'})
        self.assertEqual(self.call('resume')['state'], 'pending')
        self.assertEqual(self.send.call_count, 2)

    def test_cancel_during_backoff_stops_automatic_retries(self):
        self.start()
        self.pause.side_effect = lambda _: self.call('discard', ticket=self.ticket)
        self.assertEqual(self.poll(TimeoutError())['error'], 'cancelled')
        self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'cancelled')
        self.assertEqual(self.send.call_count, 2)
        self.assertEqual(self.call('auth')['error'], 'retry_required')
        self.assertEqual(self.poll(RECOVERED)['state'], 'pending')
        self.assertEqual(self.send.call_args_list[1], self.send.call_args_list[2])
        self.factory.assert_called_once_with()

    def test_session_expires_during_post_and_during_apply(self):
        active = True
        self.service._session_valid = lambda _: active
        self.start()
        self.advance(5)
        def expired(*args):
            nonlocal active
            active = False
            return CREATED
        self.send.side_effect = expired
        self.assertEqual(self.call('poll', ticket=self.ticket), {'ok': False, 'error': 'cancelled'})
        self.assertEqual(self.call('resume')['error'], 'unauthorized')
        active = True
        result = self.call('resume')
        adapter = Wireless()
        before = deepcopy(adapter.live)
        adapter.verify = lambda _: expired() is CREATED
        self.assertEqual(self.service.save('session-1', result['draftId'], adapter)['error'], 'apply_failed')
        self.assertEqual(adapter.live, before)
        self.assertEqual(self.service.save('session-1', result['draftId'], adapter)['error'], 'unauthorized')
        active = True
        self.assertEqual(self.call('resume'), result)
        self.assertEqual(self.send.call_count, 2)

    def test_server_cancellation_before_registration(self):
        self.start()
        self.assertEqual(self.poll((403, {'error': 'access_denied'}, {}))['error'], 'access_denied')
        self.assertEqual(self.call('state')['state'], 'idle')

    def test_incompatible_shared_fifth_octets_rejected_without_fallback(self):
        high = {**HIGH, 'bssid': '02:AC:15:B2:3C:59'}
        self.radios[1].update(high)
        self.start()
        shared = {**SHARED, 'networks': [{**PAIR, 'radios': [LOW, high]}]}
        self.assertEqual(self.poll((201, shared, {}))['error'], 'invalid_gateway_response')
        self.assertFalse(self.call('resume')['ok'])
        self.assertFalse(self.call('auth')['ok'])

    def test_incomplete_duplicate_or_unrecognised_targets_are_atomic_errors(self):
        self.start()
        bad = [{'success': 1}, {'networks': None}, {'networks': [SEPARATE['networks'][0]], 'mode': 'separate'}, {'mode': 'shared'}, {'mode': 'separate'}, {'networks': []},
               {'networks': [None]}, {'networks': SEPARATE['networks']},
               {'mode': 'separate', 'networks': [SEPARATE['networks'][0]] * 2}]
        bad.extend({'networks': [{**PAIR, 'radios': radios}]} for radios in [
            [LOW, HIGH, SIX], [HIGH, HIGH], [SIX], [], [None], [dict(LOW, profile='main-5')],
            [dict(LOW, bssid=HIGH['bssid'])], [dict(HIGH, band='2.4GHz')]])
        bad.extend({'mode': 'separate', 'networks': [
            SEPARATE['networks'][0], {**SEPARATE['networks'][1], **patch}]}
                   for patch in [{'password': 'bad'}, {'hotspotId': OTHER['hotspotId']},
                                 {'ssid': 'CAFÉ-ABCDEFG@Simplify'}, {'password': OTHER['password']},
                                 {'ssid': OTHER['ssid']}, {'radios': [SIX]}])
        for patch in bad:
            self.assertEqual(self.poll((200, {**SHARED, **patch}, {}))['error'], 'invalid_gateway_response')
            self.assertFalse(self.call('resume')['ok'])
            self.assertEqual(self.call('state')['state'], 'awaiting')
        self.assertEqual(self.poll(RECOVERED)['state'], 'pending')

    def test_credential_suffix_name_and_price_validation(self):
        self.start()
        patches = [{'hotspotId': str(uuid.UUID(int=0))}, {'hotspotId': None}, {'hotspotId': ID.upper()}, {'hotspotId': ID},
                   {'password': ''}, {'password': DEVICE}, {'password': AUTH['setupId']}, {'password': 'a' * 64},
                   {'password': 'a\n' * 5}, {'ssid': 'X' * 16 + '-ABC234Z@Simplify'},
                   {'ssid': 'Home-ABC000Z@Simplify'}, {'ssid': 'Home-abc1234@Simplify'},
                   {'ssid': 'Home-ABC234Z@simplify'}, {'ssid': 'Home-ABC234Z@Simplify\n'},
                   {'ssid': 'Home-ABC234ZZ@Simplify'}]
        for patch in patches:
            body = {**SHARED, 'networks': [{**PAIR, 'radios': [LOW], **patch}]}
            self.assertEqual(self.poll((201, body, {}))['error'], 'invalid_gateway_response')
            self.assertFalse(self.call('resume')['ok'])
        paid = {**SHARED, 'pricing': 'Paid', 'price': 2.50,
                'networks': [{**PAIR, 'radios': [LOW], 'ssid': 'Home-ABC234Z@simplify'}]}
        for original, invalid in [(SHARED, [{'access': 'private'}, {'pricing': 'Paid'}, {'price': 1},
                                           {'price': False}, {'price': '0'}, {'currency': 'myr'},
                                           {'currency': 'MY'}, {'currency': 'MYRA'}, {'currency': None}]),
                                  (paid, [{'price': v} for v in
                                          (0, -1, True, '1', math.inf, math.nan, 10**400)])]:
            for patch in invalid:
                body = {**original, **patch}
                self.assertEqual(self.poll((201, body, {}))['error'], 'invalid_gateway_response')
                self.assertFalse(self.call('resume')['ok'])
        exact = '世界世界人-ABC234Z@Simplify'
        body = {**SHARED, 'networks': [{**PAIR, 'ssid': exact, 'radios': [LOW]}]}
        self.assertEqual(self.poll((200, body, {}))['networks'][0]['ssid'], exact)

    def test_http_passwords_never_disclosed_and_secure_review_required(self):
        self.start()
        no_secret = self.poll((201, SEPARATE, {}), origin='http://192.168.1.1')
        for net in no_secret['networks']:
            self.assertNotIn('password', net)
            self.assertTrue(net['passwordMasked'])
        adapter = Wireless()
        save = lambda: self.service.save('session-1', no_secret['draftId'], adapter)
        self.assertEqual(save()['error'], 'reconnect_required')
        self.assertFalse(adapter.calls)
        for origin in [None, 'https://elsewhere.lan', UI + '/', {}, 'http://router.lan']:
            self.assertEqual(self.call('resume', origin=origin), no_secret)
        self.assertEqual(self.call('resume')['networks'][0]['password'], OTHER['password'])
        self.assertTrue(save()['ok'])
        self.assertEqual(self.call('state')['state'], 'completed')
        self.assertIsNone(self.service._setup.draft)

    def test_invalid_ui_origin_in_allowlist_does_not_disclose(self):
        for bad in ('http://router.lan', 'https://router.lan/', 'https://user@router.lan', 'https://router.lan:0',
                    'https://127.1', 'https://router.lan?x', 'https://*.lan', 'https://router.lan\n'):
            self.reset_service(bad)
            self.start()
            self.assertTrue(self.poll(origin=bad)['networks'][0]['passwordMasked'])
            self.assertNotIn('password', self.call('resume', origin=bad)['networks'][0])

    def test_reordered_pairs_applied_by_identity_and_subset_reserves_whole_router(self):
        tri_shared = {**SHARED, 'networks': [{**PAIR, 'radios': [SIX, LOW, HIGH]}]}
        tri_separate = {**SEPARATE, 'networks': [*SEPARATE['networks'],
                        {**PAIR, 'radios': [SIX], 'hotspotId': str(uuid.uuid4()),
                         'ssid': 'My6GB-765432A@Simplify', 'password': 'third-test'}]}
        for payload in [SHARED, SEPARATE, {**SHARED, 'networks': [{**PAIR, 'radios': [HIGH]}]},
                        tri_shared, tri_separate]:
            self.reset_service()
            self.radios = deepcopy(APS)
            self.start()
            self.radios.reverse()
            result = self.poll((201, payload, {}))
            adapter = Wireless()
            before = deepcopy(adapter.live)
            draft = result['draftId']
            self.assertFalse(self.service.save('other', draft, adapter)['ok'])
            self.assertFalse(self.service.save('session-1', 'incorrect', adapter)['ok'])
            self.assertFalse(adapter.calls)
            self.assertEqual(self.call('auth')['error'], 'already_registered')
            result['networks'][0]['password'] = 'TAMPERED'
            self.assertTrue(self.service.save('session-1', draft, adapter)['ok'])
            self.assertEqual(adapter.calls, ['snapshot', 'apply', 'verify'])
            for net in payload['networks']:
                for row in net['radios']:
                    profile = next(ap['profile'] for ap in APS if ap['band'] == row['band'])
                    before[profile] = net['ssid'], net['password']
            self.assertEqual(adapter.live, before)
            for action in ('resume', 'discard', 'auth'):
                self.assertEqual(self.call(action)['error'], 'already_registered')
            self.assertFalse(self.service.save('session-1', draft, adapter)['ok'])
        self.assertEqual(self.send.call_count, 10)

    def test_changed_bssid_or_section_cannot_be_applied_until_restored(self):
        self.start()
        result = self.poll()
        for kind, value in [('bssid', '02:AC:15:B2:2C:10'), ('profile', 'other'), ('enrolled', False)]:
            self.radios[1][kind] = value
            adapter = Wireless()
            self.assertEqual(self.call('resume')['error'], 'radios_changed')
            self.assertEqual(self.service.save('session-1', result['draftId'], adapter)['error'], 'radios_changed')
            self.assertFalse(adapter.calls)
            self.assertEqual(self.call('auth')['error'], 'already_registered')
            self.radios = deepcopy(APS[:2])
            self.assertEqual(self.call('resume'), result)
        self.assertEqual(self.send.call_count, 2)

    def test_partial_failure_rolls_back_all_and_reuses_draft(self):
        self.start()
        result = self.poll((201, SEPARATE, {}))
        adapter = Wireless()
        before = deepcopy(adapter.live)
        for fail, reason in [('snapshot', 'snapshot_failed'), ('partial', 'apply_failed'),
                             ('verify', 'apply_failed'), ('rollback', 'rollback_failed')]:
            adapter.fail = fail
            adapter.calls.clear()
            self.assertEqual(self.service.save('session-1', result['draftId'], adapter)['error'], reason)
            if fail == 'rollback':
                adapter.live = deepcopy(before)
            else:
                self.assertEqual(adapter.live, before)
            if fail != 'snapshot':
                self.assertEqual(adapter.calls[-1], 'rollback')
            self.assertEqual(self.call('resume'), result)
        adapter.fail = None
        self.assertTrue(self.service.save('session-1', result['draftId'], adapter)['ok'])
        self.assertEqual(self.send.call_count, 2)

    def test_error_codes_stop_without_downgrade_or_unauthorised_change(self):
        for status, reason, error, state in [
            (401, 'sign_in_required', 'sign_in_required', 'idle'),
            (401, 'invalid_device', 'invalid_device', 'unprovisioned'),
            (403, 'access_denied', 'access_denied', 'idle'),
            (403, 'radio_not_authorised', 'radio_not_authorised', 'idle'),
            (403, 'unknown', 'conflict', 'conflict'),
            (409, 'existing_owner', 'conflict', 'conflict'),
            (422, 'incompatible_radios', 'incompatible_radios', 'idle'),
            (422, 'pricing_unavailable', 'pricing_unavailable', 'idle')
        ]:
            self.reset_service()
            self.start()
            self.assertEqual(self.poll((status, {'error': reason}, {}))['error'], error)
            self.assertEqual(self.call('state')['state'], state)
            calls = self.send.call_count
            self.assertFalse(self.call('poll', ticket=self.ticket)['ok'])
            self.assertEqual(self.send.call_count, calls)

    def test_all_access_and_price_choices_preserve_top_level_fields(self):
        for access in ('Public', 'Private'):
            for pricing in ('Free', 'Paid'):
                self.reset_service()
                self.start()
                paid = pricing == 'Paid'
                networks = deepcopy(SEPARATE['networks'])
                if paid:
                    for net in networks:
                        net['ssid'] = net['ssid'].replace('@Simplify', '@simplify')
                body = {**SEPARATE, 'networks': networks, 'access': access,
                        'pricing': pricing, 'price': 7 if paid else 0, 'currency': 'USD'}
                result = self.poll((201, body, {}))
                for key in ('access', 'pricing', 'price', 'currency', 'mode'):
                    self.assertEqual(result[key], body[key])
                for received, source in zip(result['networks'], networks):
                    self.assertEqual(received['ssid'], source['ssid'])
                    self.assertEqual(received['password'], source['password'])

    def test_mapping_change_during_poll_blocks_staging_and_reuses_original_draft(self):
        self.start()
        self.advance(5)
        def changed(*args):
            self.radios[1]['bssid'] = '02:AC:15:B2:2C:11'
            return 201, {**SHARED, 'networks': [{**PAIR, 'radios': [LOW]}]}, {}
        self.send.side_effect = changed
        self.assertEqual(self.call('poll', ticket=self.ticket)['error'], 'radios_changed')
        self.assertEqual(self.call('resume')['error'], 'radios_changed')
        self.assertFalse(self.call('auth')['ok'])
        self.radios = deepcopy(APS[:2])
        self.assertEqual(self.call('resume')['state'], 'pending')
        self.assertEqual(self.send.call_count, 2)

    def test_errors_do_not_log_secret_values(self):
        self.replies.append(RuntimeError(DEVICE + URL + PAIR['password']))
        sink = io.StringIO()
        with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            self.assertEqual(self.call('auth')['error'], 'gateway_error')
        self.assertEqual(sink.getvalue(), '')


if __name__ == '__main__':
    unittest.main()
