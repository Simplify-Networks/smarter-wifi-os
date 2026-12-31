'use strict';
// Discover eligible primary access points from OpenWrt, never from the
// browser, guessed MAC offsets, a site survey or a vendor provisioning list.
import { readfile } from 'fs';
import { cursor } from 'uci';

function fullMatch(value,pattern) {
    const m=match(value,pattern);
    return m && m[0]===value;
}
function disabled(v) { return index(['1','true','yes','on','enabled'],v) >= 0; }
const bandLabels={'2g':'2.4GHz','5g':'5GHz','6g':'6GHz'};
const bands=['2.4GHz','5GHz','6GHz'];
function selectedAP(c,profile) {
    const ap = c.get_all('wireless', profile);
    if (profile=='smo_guest' || ap?.['.type'] != 'wifi-iface' || ap.mode != 'ap' || disabled(ap.disabled) ||
        type(ap.device) != 'string' || !fullMatch(ap.device, /^[A-Za-z0-9_]+$/) ||
        index(['psk2','sae','sae-mixed'],ap.encryption) < 0) return null;
    // Never change a guest, unrelated bridge or ambiguous virtual AP.
    const networks=type(ap.network)==='array'?ap.network:split(ap.network||'',/\s+/);
    if (length(networks)!==1 || networks[0]!=='lan' || match(lc(profile),/(^|_)guest/)) return null;
    const radio = c.get_all('wireless',ap.device);
    if (radio?.['.type'] != 'wifi-device' || disabled(radio.disabled) ||
        (radio.type != null && radio.type != 'mac80211') ||
        index(['2g','5g','6g'],radio.band) < 0 ||
        (radio.band == '6g' && ap.encryption != 'sae')) return null;
    for (let field in ['sae_password','wpa_psk_file','wpa_psk','ppsk','mld','owe_transition_ifname'])
        if (exists(ap,field)) return null;
    for (let field in ['wds','ft_over_ds','ieee80211r']) if (disabled(ap[field])) return null;
    for (let item in [ap,radio])
        for (let field in ['smart_connect','smartconnect','band_steering','bandsteering','ssid_sync',
                           'smart_connect_group','steering_group'])
            if (exists(item,field) && index(['','off','disabled','no','false','0'],item[field])<0) return null;
    return {ap,band:bandLabels[radio.band]};
}

function mac(s) {
    if (type(s)!='string' || !fullMatch(s,/^[A-Fa-f0-9]{2}(:[A-Fa-f0-9]{2}){5}$/) ||
        s=='00:00:00:00:00:00' || (int(substr(s,0,2),16)&1)) return null;
    return uc(s);
}
function frequencyMatches(band,mhz) {
    if (type(mhz)!='int' && type(mhz)!='double') return false;
    return band==='2.4GHz' ? mhz>=2400 && mhz<=2500 :
           band==='5GHz' ? mhz>=4900 && mhz<5925 :
           band==='6GHz' && mhz>=5925 && mhz<=7125;
}
export function inventory(bus) {
    const c=cursor(), status=bus.call('network.wireless','status',{});
    if (type(status)!='object') return [];
    // Include guest interfaces in ambiguity checks even though only a configurable
    // primary AP is ever offered. Reject a reused profile, ifname or BSSID.
    let bindings=[], names={}, addresses={};
    for (let radio,link in status) {
        if (!link?.up || type(link.interfaces)!='array') continue;
        for (let item in link.interfaces) {
            const device=item?.ifname;
            if (type(device)!='string' || !fullMatch(device,/^[A-Za-z0-9_.-]{1,15}$/)) continue;
            const info=bus.call('iwinfo','info',{device});
            names[device]=(names[device]??0)+1;
            const addr=info?.mode==='Master' ? mac(info.bssid) : null;
            if (addr) addresses[addr]=(addresses[addr]??0)+1;
            push(bindings,{radio,profile:item.section,device,addr,info});
        }
    }
    let candidates=[], seen={}, rows=[];
    c.foreach('wireless','wifi-iface',function(item) {
        const profile=item['.name'];
        if (type(profile)!=='string' || !fullMatch(profile,/^[A-Za-z0-9_]{1,96}$/)) return;
        const cfg=selectedAP(c,profile);
        if (cfg) push(candidates,{profile,cfg});
    });
    // Do not permanently claim a partial inventory while an otherwise
    // eligible radio is still coming up, has changed, or cannot be identified.
    for (let candidate in candidates) {
        const cfg=candidate.cfg, profile=candidate.profile, band=cfg.band;
        if (seen[band]) return [];
        seen[band]=true;
        const active=filter(bindings,x=>x.profile===profile);
        if (length(active)!==1 || active[0].radio!==cfg.ap.device) return [];
        const device=active[0].device, info=active[0].info, bssid=active[0].addr;
        if (!bssid || names[device]!==1 || addresses[bssid]!==1 ||
            type(info.ssid)!=='string' || info.ssid!==cfg.ap.ssid ||
            !frequencyMatches(band,info.frequency)) return [];
        const net=bus.call('network.device','status',{name:device});
        if (!net?.up || net.present===false || net.carrier===false) return [];
        push(rows,{profile,band,bssid,device,radio:cfg.ap.device,security:cfg.ap.encryption});
    }
    return sort(rows,(a,b)=>index(bands,a.band)-index(bands,b.band));
}

// Only board-declared hardware identities are trusted. Missing platform
// support disables first use. Provisioned credentials require no new claim.
function boardSerial(board) {
    let value=readfile('/sys/firmware/devicetree/base/serial-number',66);
    if (value && substr(value,-1)==='\x00') value=substr(value,0,length(value)-1);
    if (!value) value=readfile('/sys/class/dmi/id/product_serial',66);
    if (!value) value=board.serial_number||board.serial;
    if (type(value)!=='string') return null;
    const serial=uc(trim(value));
    if (index(['UNKNOWN','NONE','NULL','DEFAULT','UNDEFINED','INVALID','NOT_SPECIFIED'],serial)>=0 ||
        fullMatch(serial,/^0+$/) || !fullMatch(serial,/^[A-Z0-9][A-Z0-9._-]{0,63}$/)) return null;
    return serial;
}
export function identity(bus,rows) {
    if (type(rows)!=='array'||!length(rows)) return null;
    const board=bus.call('system','board',{});
    if (type(board?.model)!=='string' || !fullMatch(board.model,/^[A-Za-z0-9][A-Za-z0-9 ._+\/-]{0,63}$/) ||
        index(['UNKNOWN','GENERIC','NONE','DEFAULT'],uc(board.model))>=0) return null;
    let platform={};
    const data=readfile('/etc/board.json',131072);
    if (data) try {platform=json(data);} catch(e) {return null;}
    const macAddress=mac(platform?.system?.label_macaddr??board.label_macaddr);
    const serialNumber=boardSerial(board);
    if (!macAddress || !serialNumber) return null;
    return {macAddress,serialNumber,model:board.model,osVersion:'1.0.3',
        radios:map(rows,r=>({band:r.band,bssid:r.bssid}))};
}
