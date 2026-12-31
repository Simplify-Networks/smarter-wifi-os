'use strict';
// Shared stub state used by native ucode board and UCI adapters.
import { files,sections } from './fixture.uc';
import { inventory,identity } from './inventory.uc';
const metadata='/etc/board.json', serial='/sys/firmware/devicetree/base/serial-number';
files[metadata]='{"system":{"label_macaddr":"02:31:ab:0c:00:10"}}';
files[serial]='sw.1024\x00';
let status={}, info={}, board={model:'Thunderbird 5G'};
function add(n,band,frequency,encryption) {
    const name='lan_'+n, radio='radio'+n, ifname='phy'+n+'-ap0';
    sections[radio]={'.name':radio,'.type':'wifi-device',type:'mac80211',band};
    sections[name]={'.name':name,'.type':'wifi-iface',network:n===0?'lan':['lan'],
                    mode:'ap',ssid:'Home'+n,device:radio,encryption};
    status[radio]={up:true,interfaces:[{ifname,section:name}]};
    info[ifname]={mode:'Master',bssid:'02:31:ab:0c:01:1'+n,ssid:sections[name].ssid,frequency};
}
const bus={call:function(target,method,args){
    if (target==='network.wireless') return status;
    if (target==='iwinfo') return info[args.device];
    if (target==='network.device') return {up:true,present:true,carrier:true};
    if (target==='system') return board;
}};
function check(value,id) {if(!value) die('inventory test '+id);}
add(1,'5g',5180,'sae-mixed');
add(0,'2g',2437,'psk2');
let rows=inventory(bus);
check(length(rows)===2 && rows[0].band==='2.4GHz' &&
      rows[0].bssid==='02:31:AB:0C:01:10' && rows[1].profile==='lan_1',1);
let router=identity(bus,rows);
check(router?.macAddress==='02:31:AB:0C:00:10' && router.serialNumber==='SW.1024' &&
      length(router.radios)===2 && length(keys(router.radios[0]))===2 &&
      router.model===board.model && router.osVersion==='1.0.3',2);
add(2,'6g',5955,'psk2');
check(length(inventory(bus))===2,3);
sections.lan_2.encryption='sae';
check(inventory(bus)[2].band==='6GHz',4);
sections.radio1.smart_connect='1';
check(length(inventory(bus))===2,5);
delete sections.radio1.smart_connect;
sections.lan_2.disabled='1';
sections.lan_1.network='guest';
check(length(inventory(bus))===1,6);
sections.lan_1.network='lan';
info['phy1-ap0'].mode='Client';
check(!length(inventory(bus)),7);
info['phy1-ap0'].mode='Master';
info['phy1-ap0'].bssid='03:31:AB:0C:01:11';
check(!length(inventory(bus)),8);
info['phy1-ap0'].bssid=info['phy0-ap0'].bssid;
check(!length(inventory(bus)),9);
info['phy1-ap0'].bssid='02:31:AB:0C:01:11';
status.radio1.up=false;
check(!length(inventory(bus)),10);
status.radio1.up=true;
add(3,'5g',5200,'sae');
check(!length(inventory(bus)),11);
sections.lan_3.network='guest';
check(length(inventory(bus))===2,12);
files[serial]='UNKNOWN';
check(!identity(bus,rows),13);
delete files[serial];
files['/sys/class/dmi/id/product_serial']='test-2\n';
check(identity(bus,rows).serialNumber==='TEST-2',14);
files[metadata]='{"network":{"lan":{"macaddr":"02:31:AB:0C:00:10"}}}';
check(!identity(bus,rows),15);
board.label_macaddr='02:31:AB:0C:00:10';
check(identity(bus,rows).macAddress===board.label_macaddr,16);
board.model='unknown';
check(!identity(bus,rows),17);
