include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-simplify
PKG_VERSION:=1.0.3
PKG_RELEASE:=16
PKG_LICENSE:=Apache-2.0
PKGARCH:=all

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-simplify
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Simplify Smarter WiFi OS router administration
  DEPENDS:=+luci-base +luci-theme-bootstrap +rpcd-mod-luci +rpcd-mod-iwinfo +rpcd-mod-file +luci-mod-network +luci-mod-system +cgi-io +luci-app-firewall +firewall4 +sqm-scripts +kmod-sched-cake +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +ucode-mod-uloop +ucode-mod-digest +ucode-mod-uclient +ca-bundle +libustream-mbedtls
  PKGARCH:=all
endef

define Build/Compile
endef

define Package/luci-app-simplify/install
	$(CP) ./files/* $(1)/
endef

define Package/luci-app-simplify/postinst
#!/bin/sh
if [ -z "$$IPKG_INSTROOT" ]; then
    if [ -x /etc/init.d/simplify-registration-mock ]; then
        if /etc/init.d/simplify-registration-mock running >/dev/null 2>&1; then
            /etc/init.d/simplify-registration-mock stop
        fi
        /etc/init.d/simplify-registration-mock disable
    fi
    /etc/init.d/simplify-registration enable
    /etc/init.d/simplify-registration restart
fi
endef

define Package/luci-app-simplify/prerm
#!/bin/sh
if [ -z "$$IPKG_INSTROOT" ] && [ "$$PKG_UPGRADE" != "1" ] && [ -x /usr/sbin/smarterwifi-theme ]; then
    /usr/sbin/smarterwifi-theme disable
fi
endef

$(eval $(call BuildPackage,luci-app-simplify))
