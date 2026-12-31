# Smarter WiFi OS

**Developer preview · 1.0.3-r16**  |  [Apache License 2.0](LICENSE)  |  [Vendor integration](docs/vendor-integration.md)

Smarter WiFi OS brings router settings and WiFi sharing into one interface built on [OpenWrt](https://github.com/openwrt/openwrt) and [LuCI](https://github.com/openwrt/luci). This repository contains the source for the Simplify router interface, its local registration service and offline tests.

[Desktop dashboard](docs/dashboard-desktop.png) · [Mobile dashboard](docs/dashboard-mobile.png) · [Run the tests](docs/development.md)

## Firmware availability

No router model has been qualified for this preview. There is no image to flash. Simplify will announce supported models and installation instructions after hardware testing.

## A first look

In the preview, a host can give a studio private, paid access while keeping a courtyard network public and free. The dashboard shows usage and activity for both networks. The examples below use simulated accounts and transactions.

![Smarter WiFi OS desktop preview showing two example networks and simulated hosting activity](docs/dashboard-desktop.png)

## What you can evaluate

| Feature | Preview scope |
| --- | --- |
| Router administration | The LuCI interface covers WiFi settings, connected devices, guest networks, firewall rules and diagnostics. |
| Network setup | The lab flow supports one shared WiFi name or separate names across eligible bands. It lets you review a draft before applying changes. |
| Sharing and reporting | The lab simulates social sign-in, public or private access, free or paid pricing, approved users, GIGA balances and earnings. It collects no payments. |
| Ask Claudia | The local assistant uses predefined rules and router readings to answer common questions. |

Live Simplify gateway access is disabled in this build. The sample host dashboard runs on the designated virtual lab board. The cloud backend and production credentials are outside this repository.

## For developers and router manufacturers

- [Run the offline tests](docs/development.md) without a router or Simplify account.
- [Review the OpenWrt package](luci-app-simplify/Makefile) and [router service](luci-app-simplify/files/usr/share/simplify/).
- [Read the enrolment and recovery design](luci-app-simplify/registration/README.md).
- [Add the package to an OpenWrt build](docs/vendor-integration.md).
- [Plan a hardware evaluation](docs/hardware.md).

For integration enquiries, contact [Simplify](mailto:support@simplify.network) with your router model, board revision and OpenWrt version. Please leave out keys, passwords and device identifiers.

## Licensing

Simplify licenses its original code and documentation under the [Apache License, Version 2.0](LICENSE). You may download, customise and distribute that software with commercial routers under those terms. Include the licence, preserve applicable notices and mark the files you change.

See [NOTICE](NOTICE) for artwork, brand and third-party exclusions. The software licence does not grant access to Simplify cloud services. OpenWrt, LuCI and other firmware components retain their own licences.
