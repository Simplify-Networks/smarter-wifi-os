"""Offline deployment-adapter checks. No gateway, files with secrets or root access."""
import io
import json
import os
from pathlib import Path
import ssl
import stat
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from registration import verified_https as adapter

BASE = 'https://register.simplify.network/os/v1'
AUTH = {'flow': 'radio-v1', 'timezone': 'Asia/Kuala_Lumpur', 'osVersion': '1.0.3',
        'radios': [{'band': '2.4GHz', 'bssid': '02:AC:15:A1:2C:20'}]}
CREATE = {'setupId': 'S' * 43}
DEVICE = 'D' * 43
HEADERS = {'Authorization': 'Bearer ' + DEVICE, 'Content-Type': 'application/json',
           'Idempotency-Key': '550e8400-e29b-41d4-a716-446655440000'}


class VerifiedTransportTest(unittest.TestCase):
    def setUp(self):
        # Block unexpected networking independently of the mocked HTTP transport.
        for name in ('socket.create_connection', 'socket.getaddrinfo'):
            block = patch(name, side_effect=AssertionError('Network forbidden'))
            block.start()
            self.addCleanup(block.stop)
        mock = patch.object(adapter.http.client, 'HTTPSConnection')
        self.connection = mock.start()
        self.addCleanup(mock.stop)
        self.client = self.connection.return_value
        self.response = self.client.getresponse.return_value
        self.response.status = 201
        self.headers = {'Content-Type': 'application/json; charset=utf-8'}
        self.response.getheader.side_effect = self.headers.get
        self.response.read.return_value = b'{"success":true}'

    def post(self, action='/auth', body=AUTH, headers=HEADERS):
        return adapter.verified_post(BASE + action, headers, body, enabled=True)

    def test_default_deny_and_exact_request_filter(self):
        with self.assertRaises(PermissionError):
            adapter.verified_post(BASE + '/auth', HEADERS, AUTH)
        for url in ['http://register.simplify.network/os/v1/auth', BASE + '/login', BASE + '/auth/',
                    BASE + '/auth?redirect=1', BASE + '/auth#', BASE.replace('.network', '.network.invalid') + '/auth']:
            with self.assertRaises(ValueError):
                adapter.verified_post(url, HEADERS, AUTH, enabled=True)
        for extra in [{'Origin': 'https://example.invalid'}, {'Authorization': 'Basic fictional'},
                      {'Content-Type': 'text/plain'}, {'Idempotency-Key': HEADERS['Idempotency-Key'].upper()},
                      {'Idempotency-Key': '00000000-0000-0000-0000-000000000000'},
                      {'Authorization': 'Bearer fake\r\nheader: text'}]:
            with self.assertRaises(ValueError):
                self.post(headers={**HEADERS, **extra})
        for extra in [{'password': 'fictional'}, {'mac': 'fictional'}, {'timezone': {}}, {'latitude': float('nan')}]:
            with self.assertRaises(ValueError):
                self.post(body={**AUTH, **extra})
        self.connection.assert_not_called()

    def test_automatic_bearer_does_not_relax_setup_ids(self):
        auto = "sw1_" + DEVICE
        headers = {**HEADERS, "Authorization": "Bearer " + auto}
        self.assertEqual(self.post("/auth", AUTH, headers=headers)[0], 201)
        with self.assertRaises(ValueError):
            self.post("/hotspots", {"setupId": auto}, headers=headers)

    def test_only_two_verified_posts(self):
        for path, request in [('/auth', AUTH), ('/hotspots', CREATE)]:
            self.assertEqual(self.post(path, request), (201, {'success': True}, {}))
            self.assertEqual(self.connection.call_args.args, ('register.simplify.network', 443))
            tls = self.connection.call_args.kwargs['context']
            self.assertEqual(tls.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(tls.check_hostname)
            self.assertIsNone(tls.keylog_filename)
            self.assertEqual(self.client.request.call_args.args, ('POST', '/os/v1' + path))
            self.assertEqual(self.client.request.call_args.kwargs['headers'], HEADERS)
            self.assertEqual(json.loads(self.client.request.call_args.kwargs['body']), request)
            self.client.set_debuglevel.assert_called_with(0)
        self.assertEqual(self.client.close.call_count, 2)

    def test_exact_radio_auth_and_no_legacy_details(self):
        for extra in [{'callbackOrigin': 'https://router.lan'}, {'returnUrl': 'https://router.lan'},
                      {'price': 0}, {'currency': 'MYR'}, {'pricing': 'free'}, {'access': 'private'},
                      {'osVersion': '1.0.2'}, {'flow': 'radio-v2'}, {'radios': []},
                      {'radios': AUTH['radios'] * 2}, {'radios': [{'band': '6GHz', 'bssid': 'bad'}]},
                      {'radios': [{**AUTH['radios'][0], 'profile': 'main24'}]}]:
            with self.assertRaises(ValueError):
                self.post(body={**AUTH, **extra})
        for field in AUTH:
            with self.assertRaises(ValueError):
                self.post(body={k: v for k, v in AUTH.items() if k != field})
        for extra in [{'setupId': None}, {'setupId': 'short'}, {'setupId': '+' * 43},
                      {'pricing': 'Paid'}, {'code': '000000000A'}]:
            with self.assertRaises(ValueError):
                self.post('/hotspots', {**CREATE, **extra})
        with self.assertRaises(ValueError):
            self.post(headers={**HEADERS, 'Authorization': 'Bearer short'})
        self.connection.assert_not_called()

    def test_tls_failure_timeout_and_redirect(self):
        self.response.status = 307
        self.headers['Location'] = 'https://redirect.invalid/'
        with self.assertRaises(ConnectionError):
            self.post()
        self.assertEqual(self.connection.call_count, 1)
        self.response.read.assert_not_called()
        self.client.request.side_effect = ssl.SSLCertVerificationError('fictional sensitive input')
        with self.assertRaisesRegex(ConnectionError, '^Gateway connection failed$'):
            self.post()
        self.client.request.side_effect = TimeoutError('fictional sensitive input')
        with self.assertRaisesRegex(TimeoutError, '^Gateway timeout$'):
            self.post()
        self.assertEqual(self.client.close.call_count, 3)

    def test_untrusted_or_oversize_replies(self):
        self.headers.update({'Retry-After': '12', 'Set-Cookie': 'discard'})
        for status in (429, 502, 503, 504):
            self.response.status = status
            self.assertEqual(self.post(), (status, {}, {'Retry-After': '12'}))
        self.response.status = 200
        self.headers['Content-Type'] = 'text/html'
        self.assertEqual(self.post()[1], {})
        self.response.read.assert_not_called()
        self.headers['Content-Type'] = 'application/json'
        self.response.read.return_value = b'{"broken":'
        with self.assertRaises(ConnectionError):
            self.post()
        for raw in (b'[]', b'{"field":"' + b'x' * 17000 + b'"}'):
            self.response.read.return_value = raw
            self.assertEqual(self.post()[1], {})


class FakeStream(io.BytesIO):
    def fileno(self):
        return 43


class DeviceReaderTest(unittest.TestCase):
    PATH = '/protected/identity/device'

    def setUp(self):
        flags = {key: getattr(os, key) for key in
                 ('O_RDONLY', 'O_CLOEXEC', 'O_NOFOLLOW', 'O_NONBLOCK', 'O_DIRECTORY', 'O_NOCTTY')}
        self.fake = SimpleNamespace(**flags, open=Mock(), close=Mock(), fstat=Mock(), stat=Mock(), fdopen=Mock())
        mock = patch.object(adapter, 'os', self.fake)
        mock.start()
        self.addCleanup(mock.stop)

    def read(self, raw=DEVICE.encode() + b'\n', *, mode=0o600, uid=0, links=1,
             parent=0o755, folder=0o700, owner=0, swap=False):
        def info(mask, user, count=1):
            return SimpleNamespace(st_mode=mask, st_uid=user, st_nlink=count, st_size=len(raw))
        file = info(stat.S_IFREG | mode, uid, links)
        self.fake.open.side_effect = [40, 41, 42, 43]
        self.fake.fstat.side_effect = [info(stat.S_IFDIR | 0o755, 0), info(stat.S_IFDIR | parent, owner),
                                      info(stat.S_IFDIR | folder, 0), object() if swap else file]
        self.fake.stat.return_value = file
        self.fake.fdopen.return_value = FakeStream(raw)
        return adapter.read_device_credential(self.PATH, enabled=True)

    def test_no_storage_access_by_default(self):
        self.assertIsNone(adapter.read_device_credential(self.PATH))
        for path in [None, 'relative/path', '/device', '/private/../device', '/own//device']:
            self.assertIsNone(adapter.read_device_credential(path, enabled=True))
        self.fake.open.assert_not_called()

    def test_no_symlinks_and_only_root_can_read(self):
        self.assertEqual(self.read(), DEVICE)
        self.assertEqual([x.kwargs['dir_fd'] for x in self.fake.open.call_args_list], [None, 40, 41, 42])
        for call in self.fake.open.call_args_list:
            self.assertTrue(call.args[1] & os.O_NOFOLLOW)
        self.fake.stat.assert_called_once_with('device', dir_fd=42, follow_symlinks=False)
        self.assertEqual(self.read(mode=0o400), DEVICE)
        for opts in [{'mode': 0o640}, {'uid': 1}, {'links': 2}, {'parent': 0o777}, {'owner': 1},
                     {'folder': 0o755}, {'swap': True}]:
            self.assertIsNone(self.read(**opts))
        self.fake.open.side_effect = OSError('unsafe link')
        self.assertIsNone(adapter.read_device_credential(self.PATH, enabled=True))

    def test_fail_closed_on_invalid_device_file(self):
        for raw in (b'', b'\n', b'key\nkey', b'key\0', b'key\r\n', b'key space', b'x' * 42, b'+' * 43, b'x' * 44, b'x' * 4097, b'\xff'):
            self.assertIsNone(self.read(raw))


if __name__ == '__main__':
    unittest.main()
