# Evaluate the source

This preview contains an OpenWrt LuCI package. The browser screenshots show the simulated experience. The source requires a LuCI environment for interactive router administration.

## Offline checks

Use Node.js 24, npm, Python 3.10 or later and a POSIX shell with Bash. From the repository root, install the pinned test dependencies. The initial installation needs access to the npm registry or an existing package cache.

```sh
npm ci --ignore-scripts
npm test
```

The tests use simulated devices and responses. They exercise the LuCI interface, registration logic and response validation. They do not qualify hardware or verify a live account.

For additional native tests, see [router service testing](../luci-app-simplify/registration/README.md#testing). Run the storage tests on Linux with the kernel UUID interface and ucode filesystem module available.

## Source layout

- [Package definition](../luci-app-simplify/Makefile) lists the runtime dependencies.
- [LuCI interface](../luci-app-simplify/files/www/luci-static/simplify/) contains the browser components.
- [Router service](../luci-app-simplify/files/usr/share/simplify/) handles hardware identity, enrolment and network drafts.
- [Offline tests](../luci-app-simplify/tests/) include radio, configuration rollback and enrolment fixtures.

Keep production credentials out of this checkout. The build disables live access. Changing the gateway setting alone would leave the host dashboard without production account and network management services.
