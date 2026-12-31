'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const load = name => fs.readFileSync(path.resolve(__dirname,'../files',name),'utf8');
const moduleFn = new Function('baseclass','rpc',load('www/luci-static/resources/simplify/devices.js'));
const acl = JSON.parse(load('usr/share/rpcd/acl.d/luci-app-simplify-devices.json'));
const lan = {interface:'lan',proto:'static',device:'br-lan',up:true};
const peer = '52:55:C0:A8:01:02';
const dump = {interface:[lan,{interface:'wan',proto:'dhcp',device:'eth1',up:true,route:[{target:'0.0.0.0',mask:0}]}]};
const empty = {
  'network.interface.dump':dump,
  'file.exec':{code:0,stdout:''},
  'iwinfo.devices':{devices:[]},
  'luci-rpc.getDHCPLeases':{dhcp_leases:[],dhcp6_leases:[]}
};
function adapter(data) {
  const declared=[], calls=[];
  const mod=moduleFn({extend:x=>x},{declare:spec=>{
    const method=spec.object+'.'+spec.method;
    declared.push(method);
    assert.equal(spec.reject,true);
    return async (...args)=>{
      calls.push([method,...args]);
      let value=data[method];
      if (spec.params?.[0]==='device') value=value?.[args[0]];
      if (!value) throw Error('private error text');
      return structuredClone(value);
    };
  }});
  return {read:mod.read,calls,declared};
}

test('ACL grants exact read methods and one fixed command without a wildcard',async()=>{
  const {read,calls,declared}=adapter(empty);
  await read();
  assert.deepEqual(Object.keys(acl),['luci-app-simplify-devices']);
  const group=acl['luci-app-simplify-devices'];
  assert.deepEqual(Object.keys(group).sort(),['description','read']);
  assert.deepEqual(Object.keys(group.read).sort(),['file','ubus']);
  assert.deepEqual(group.read.file,{'/sbin/ip neigh show':['exec']});
  const methods=Object.entries(group.read.ubus).flatMap(([o,ms])=>ms.map(m=>o+'.'+m)).sort();
  assert.deepEqual(methods,declared.sort());
  assert.deepEqual(methods,['file.exec','iwinfo.assoclist','iwinfo.devices','iwinfo.info','luci-rpc.getDHCPLeases','network.interface.dump']);
  assert.deepEqual(calls.filter(c=>c[0]==='file.exec'),[['file.exec','/sbin/ip',['neigh','show']]]);
});
test('BusyBox neighbour data includes the VM LAN peer and excludes WAN, invalid and incomplete entries',async()=>{
  const lines=[
    '10.0.2.2 dev eth1 lladdr 52:55:0a:00:02:02 used 0/0/0 probes 1 STALE',
    '192.168.1.2 dev br-lan lladdr 52:55:c0:a8:01:02 ref 1 used 0/0/0 probes 4 REACHABLE',
    '192.168.1.3 dev br-lan INCOMPLETE',
    '192.168.1.4 dev br-lan lladdr 52:55:00:04:05:06 FAILED',
    '192.168.1.5 dev br-lan lladdr ff:ff:ff:ff:ff:ff PERMANENT',
    '192.168.1.6 dev unrelated lladdr 52:55:00:04:05:06 REACHABLE'
  ];
  const {devices,warnings}=await adapter({...empty,'file.exec':{code:0,stdout:lines.join('\n')}}).read();
  assert.deepEqual(warnings,[]);
  assert.equal(devices.length,1);assert.equal(devices[0].mac,peer);
  assert.equal(devices[0].interface,'lan');assert.equal(devices[0].status,'reachable');
  assert.equal(devices[0].signal,null);assert.deepEqual(devices[0].ips,['192.168.1.2']);
});
test('a second logical name on a default-routed device cannot admit WAN neighbours',async()=>{
  const routed={interface:'fibre',device:'br-lan',proto:'static',up:true,route:[{target:'::',mask:0,table:5}]};
  const s=await adapter({...empty,'network.interface.dump':{interface:[lan,routed]},
    'file.exec':{code:0,stdout:'2001:db8::1 dev br-lan lladdr '+peer+' REACHABLE'}}).read();
  assert.deepEqual(s.devices,[]);
});
test('a stale neighbour and lease remain distinct from present AP association evidence',async()=>{
  const dev='phy0-ap0';
  const station={mac:peer,connected_time:1800,inactive:42,signal:-58,rx:{bytes:0},tx:{bytes:12345678}};
  const payload={...empty,
    'iwinfo.devices':{devices:[dev,dev,'sta0','phy1-ap0']},
    'iwinfo.info':{[dev]:{mode:'Master',ssid:'Home',frequency:5180},sta0:{mode:'Client'},'phy1-ap0':{mode:'Master',frequency:5975,ssid:'Guest'}},
    'iwinfo.assoclist':{[dev]:{results:[station,station]},'phy1-ap0':{results:[{mac:peer,signal:0}]}},
    'file.exec':{code:0,stdout:['fd00::1 dev br-lan lladdr '+peer+' STALE','192.168.1.2 dev br-lan lladdr '+peer+' REACHABLE'].join('\n')},
    'luci-rpc.getDHCPLeases':{dhcp_leases:[{macaddr:peer.toLowerCase(),ipaddr:'192.168.1.2',hostname:'Study',expires:1800}]}
  };
  const {read,calls}=adapter(payload);
  const {devices}=await read();
  assert.equal(devices.length,1);const row=devices[0];
  assert.equal(row.status,'associated');assert.equal(row.name,'Study');
  assert.equal(row.associations.length,2);assert.equal(row.associations[1].signal,null);
  assert.equal(row.associations[1].band,'6 GHz');
  assert.equal(row.ssid,'Home');assert.equal(row.band,'5 GHz');assert.equal(row.signal,-58);
  assert.equal(row.rxBytes,0);assert.equal(row.txBytes,12345678);assert.equal(row.connectedSeconds,1800);
  assert.deepEqual(row.ips,['192.168.1.2','fd00::1']);assert.equal(row.neighbors.length,2);
  assert.equal(row.leases.length,1);assert.equal(row.associations[0].inactiveMs,42);
  assert.ok(!calls.some(c=>c[0]==='iwinfo.assoclist'&&c[1]==='sta0'));
});
test('no connected state from cached, permanent or DHCP-only evidence',async()=>{
  const {devices}=await adapter({...empty,
    'file.exec':{code:0,stdout:'192.168.1.2 dev br-lan lladdr '+peer+' PROBE\nfd00::3 dev br-lan lladdr 02:00:00:00:00:03 PERMANENT'},
    'luci-rpc.getDHCPLeases':{
      dhcp_leases:[{macaddr:'02:00:00:00:00:01',hostname:'expired',ipaddr:'192.168.1.11',expires:0}],
      dhcp6_leases:[{ip6addr:'fd00::3',ip6addrs:['fd00::3/128','fd00::4/128'],expires:false}]}
  }).read();
  assert.deepEqual(devices.map(r=>r.status),['cached','cached','lease','lease']);
  assert.equal(devices[2].name,null);assert.deepEqual(devices[2].ips,[]);
  assert.equal(devices[3].mac,null);assert.deepEqual(devices[3].ips,['fd00::3','fd00::4']);
  assert.equal(devices[3].leases[0].expires,false);
});
test('optional RPC failures produce safe warnings, and loss of all evidence rejects',async()=>{
  const data={...empty,'file.exec':{code:1,stderr:'private error text'},'iwinfo.devices':null};
  const s=await adapter(data).read();
  assert.deepEqual(s.warnings,['ip neigh show','iwinfo.devices']);assert.deepEqual(s.devices,[]);
  assert.doesNotMatch(JSON.stringify(s),/private/);
  await assert.rejects(adapter({}).read(),/Device status unavailable/);
});
