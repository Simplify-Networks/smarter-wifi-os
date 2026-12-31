# Router manufacturer evaluation

The development baseline is OpenWrt 25.12.7 on an x86/64 virtual machine with one simulated 2.4 GHz access point. The screenshots show illustrative router names. Physical dual-band and tri-band support remains unverified.

## Before selecting a board

Record its model, board revision, OpenWrt target and release, flash and memory capacity, radio driver and supported recovery method. Confirm that each primary radio exposes its actual BSSID and that the board supplies a stable serial number and label MAC.

## Before distributing firmware

1. Build the package into a test image for the exact board. Verify boot, storage capacity, LuCI authentication, networking and wired recovery on a spare unit.
2. Verify each selectable band, shared and separate WiFi names, reconnect, rollback and preservation of unselected networks.
3. With Simplify, validate first use, credential recovery, account ownership and network management on an approved test service. Test interrupted enrolment, reboot and key rotation.
4. Confirm protected storage survives upgrades and stays out of downloadable backups. Test recovery after reset.
5. Confirm distribution rights, review the signing process and publish installation instructions for the tested hardware revision.

The preview includes no factory or upgrade images. Do not upload a source ZIP or LuCI package to a firmware upgrade screen.
