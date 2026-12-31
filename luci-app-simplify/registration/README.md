# Automatic router enrolment in v1.0.3-r16

The OpenWrt package includes the service, procd startup script, mock wizard, LuCI adapter and protected reveal endpoint. There is no separate lab installation, device list, Python or Node runtime dependency. The Python code here is an offline compatibility harness for the two post-enrolment operations. The three supplied reference modules live under `tests/os-reference`.

## Deployment boundary

`files/usr/share/simplify/gateway.uc` has a build-time `LIVE_GATEWAY = false` guard. No user setting, RPC or environment variable can enable it. The installed service selects a fictional local transport only on the QEMU lab board. QEMU uses real observed AP mappings, its observed virtual Ethernet address and a fictional model and serial. Other boards display a paused setup message and retain manual editing. No production credentials ship with this release.

Once Simplify approves deployment, prepare a separately reviewed build. The vendor must supply its single fleet enrolment-only key using trusted configuration, independent of the distributed APK. Use root-owned directory `/etc/simplify-private` with mode 0700 and a root-owned regular file `enrollment.key` with mode 0400 or 0600. Its value is 43 base64url characters with an optional trailing newline. Never put it on a command line, in UCI, in a web asset or in diagnostics. A vendor master key, server signing keys, social secrets and client certificates have no role on the router. Existing units may have a protected `device.key` in this directory. First use imports an existing 43-character device token or `sw1_` plus 43 characters and skips enrolment. Newly manufactured units need no per-device key or CSV.

## Mock account and reporting

The QEMU service binds a fictional provider identity to the authenticated administrator session. Google, Facebook, Apple and WeChat each represent one test account. These fixtures demonstrate the screens without making identity, billing or gateway requests. Account details expire with the session or service restart. The enrolment credential, pending operation and ownership stay on the router. Use the original administrator and sample provider after signing in again. Earlier lab records without a stored provider require the original administrator and the Google fixture. Older completed records cannot supply historical reports.

`hostState`, `hostLogin`, `hostLogout`, `hostContinue`, `hostReport` and `hostPolicy` are actions on the existing local registration object. The daemon checks the LuCI session and router ownership before exposing registered networks or changing sample policies. The current mock balance is specific to the router. Sample rates, usage, credits, earnings and pending statuses are demonstration values. A production release requires Simplify to validate account binding, GIGA scope, reporting units, settlement and guest targeting. These actions are disabled outside mock mode.

## First use and recovery

1. The administrator selects **Your Smarter WiFi**, signs in to a sample account and selects **Create Smarter WiFi**. The native service checks the LuCI session, username and wireless ACLs. It serializes calls and holds an exclusive store lock. Manual edits make no gateway calls.
2. `inventory.uc` reads the board model, label MAC and serial, matches primary LAN APs against UCI, netifd and iwinfo, and includes all supported targets in canonical order. It rejects unknown, ambiguous and incomplete active mappings. Board integration must supply the actual label MAC and serial. It never infers a BSSID or accepts a typed identity.
3. `enrollment.uc` persists a UUID, a 32-byte random nonce and the original six-field request before sending `POST /os/v1/enroll`. Only this request has the vendor `X-API-Key`. Simplify creates the inventory. Timeouts, 429 and 502–504 use bounded backoff and Retry-After. Recovery compares all hardware fields and preserves the saved OS version. A valid 200 or 201 atomically replaces the claim with the individual credential. Revocation, denial, conflict and malformed data stop the flow. An expired vendor key does not affect reuse of an issued credential.
4. `registration.uc` uses the device bearer and an independent setup UUID for `POST /os/v1/auth` and `POST /os/v1/hotspots`. The first sends radio-v1, version, IANA time zone and actual radios. The second sends only setupId. Mock sign-in and first-time verification take place in the account dialog. The wizard reuses that session for network choices. Checks wait at least five seconds, respect Retry-After and end at expiry. No approval code, browser callback or remote cancel call is used. Lost responses reuse the request. An uncertain registration is held for review on expiry.
5. The daemon validates the whole result, including unique IDs, band and BSSID matches, V5 compatibility, SSID suffixes, pricing and access. It protects all selected networks in one draft. A subset reserves the whole router. An authorised user can resume the draft after restarting, with fresh authentication as the same account. No radio changes occur before **Save & Apply**.
6. Ordinary registration RPCs always mask passwords. Only the HTTPS LuCI POST controller can request plaintext for the existing editor. It requires a valid session, matching draft, TLS and CSRF protection. HTTP review uses an empty placeholder and a wired or securely saved reconnection acknowledgement. HTTP save sends the draft ID to the daemon, which verifies all mappings, original values and the complete UCI delta. The existing HTTPS editor retains its checked group transaction. On failure, undo or timeout, resume the same draft. The daemon also recovers an interrupted unconfirmed HTTP transaction after reboot if the previous or tentative group still matches. A foreign change requires operator review.

## Protected storage

The state file and marker are root-only. Replacement writes a private temporary file, checks it, syncs, renames, syncs again and verifies the result. A damaged record, unsafe permissions, links or unexpected state loss fail closed. QEMU uses the separate `/etc/simplify-mock` directory and a randomly generated test key. Never copy mock data to a device. Ordinary reboots and APK upgrades retain the store. The package excludes these paths from its payload and adds no backup-export rules. For full firmware replacements the vendor must preserve the private store on protected persistent storage independently of downloadable configuration backups. Root file permissions provide access control. Hardware-backed storage, power-loss behaviour and the board-specific upgrade path need vendor qualification.

After a factory reset that loses the credential, contact Simplify for operator review. A full wipe is indistinguishable locally from a fresh router. The gateway's identity conflict check is essential. Never erase a denied claim to retry. After the vendor reviews capacity, replaces an invalid enrolment key or resolves prolonged gateway unavailability, a trusted operator may resume only the original held claim. Stop the service, use the following local command on a deployment build, then start the service again. This helper cannot release a duplicate identity, revoked credential or denied device.

```sh
/etc/init.d/simplify-registration stop
ucode -e "import * as e from '/usr/share/simplify/enrollment.uc'; e.initStore('/etc/simplify-private'); if (!e.resumeClaim(e.loadStore())) die('review unavailable');"
/etc/init.d/simplify-registration start
```

## Testing

From the LuCI project root, use Python 3, the OpenWrt ucode interpreter with its fs module, Node and jsdom 26. Set UCODE and UCODE_LIB if needed. The native tests substitute controlled devices, transport, time or storage. They never call the production service.

```sh
python3 -B tests/enrollment.py
python3 -B tests/gateway_test.py
python3 -B tests/registration_native_test.py
python3 -B tests/contract-parity.py
python3 -B -m unittest discover -s tests -p 'registration*test.py'
node --test tests/*.test.cjs tests/registration-luci.cjs
```

The standalone design prototype and private VM fixtures are outside this source preview. For device testing, see the [hardware evaluation checklist](../../docs/hardware.md).

Before a live release, verify native TLS interoperability, vendor quota and rotation, true board identifiers, protected storage, physical dual and tri-band behaviour, interrupted upgrades, reconnect and rollback with a wired fallback. The lab has one active simulated 2.4 GHz AP.
