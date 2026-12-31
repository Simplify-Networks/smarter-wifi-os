# Integrating Smarter WiFi OS with OpenWrt

Router manufacturers can evaluate the Simplify package in their own OpenWrt build tree. This preview targets the OpenWrt 25.12 series. The lab used 25.12.7 on x86/64. No physical router model has been certified.

## Add the feed

Start with a clean, disposable checkout of your OpenWrt build tree on a supported Linux build host. Follow the [OpenWrt build instructions](https://github.com/openwrt/openwrt/tree/openwrt-25.12#quickstart) for prerequisites.

Keep the existing package and LuCI feeds. If there is no local `feeds.conf`, first copy `feeds.conf.default` to `feeds.conf`. Add the following line once to `feeds.conf`.

```text
src-git simplify https://github.com/Simplify-Networks/smarter-wifi-os.git
```

From the OpenWrt tree, fetch the feeds and select the package.

```sh
./scripts/feeds update -a
./scripts/feeds install -a
make menuconfig
```

Choose your target, subtarget and device profile. Under **LuCI → Applications**, select **luci-app-simplify**. Select the built-in option to include it in the image. Save the configuration.

```sh
make defconfig
grep '^CONFIG_PACKAGE_luci-app-simplify=y$' .config
make package/feeds/simplify/luci-app-simplify/compile V=s
```

Confirm that the configuration check prints the selected package. For a repeatable build, record the OpenWrt revision and all feed commits, including the result of `git -C feeds/simplify rev-parse HEAD`. Validate the [package dependencies](../luci-app-simplify/Makefile) against your board and kernel. This procedure has not been qualified on a vendor board.

## Evaluate the interface

Use a disposable lab image with a wired recovery path. The package provides the LuCI interface, the `simplify-registration` service and a theme helper. After installing it on the lab device, open the router's HTTPS LuCI interface at `/cgi-bin/luci/admin/simplify`. Manual WiFi editing is independent of host sign-in.

The packaged gateway is disabled. Only the designated QEMU board runs the simulated hosting workflow. The lab uses sample accounts, access rules, pricing and aggregate data usage. An API key alone cannot enable live service in this build.

## Prepare for distribution

- Review the [hardware checklist](hardware.md) for each board revision and validate the factory installation, upgrade and recovery procedures.
- Keep the [Apache licence](../LICENSE) and [notices](../NOTICE) in your distribution. The package installs both under `/usr/share/licenses/luci-app-simplify/`. Preserve the third-party notices under [assets](../luci-app-simplify/files/www/luci-static/simplify/assets/).
- Mark modified files. Replace excluded branding, illustrations, photographs and provider marks with assets you have rights to distribute, or obtain permission. Check the licences of all other firmware components separately.
- Arrange live service access with [Simplify](mailto:support@simplify.network). Keep vendor keys, device credentials, signing material and private server configuration outside source control and public releases.

See the [router enrolment design](../luci-app-simplify/registration/README.md) for the device identity, automatic inventory and recovery flows.
