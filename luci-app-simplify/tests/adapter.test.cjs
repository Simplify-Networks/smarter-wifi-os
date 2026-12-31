'use strict';
// Run with Node 20+. The optional two paths let the same suite verify installed sources.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname,'../files/www/luci-static/resources/simplify/adapter.js'),'utf8');
const acl = JSON.parse(fs.readFileSync(process.argv[3] || path.join(__dirname,'../files/usr/share/rpcd/acl.d/luci-app-simplify.json'),'utf8'));
const factory = new Function('baseclass', 'rpc', source);
const payload = {
  'system.board': {model:'Router',board_name:'vendor,board',hostname:'Lab',kernel:'6.12',release:{description:'OpenWrt 25.12'}},
  'system.info': {uptime:0,memory:{total:4096,available:1450,free:100},load:[65536,32768,0]},
  'network.interface.dump': {interface:[
    {interface:'lan',up:true,device:'br-lan',route:[{target:'0.0.0.0',mask:0,table:125}]},
    {interface:'wan',up:false,proto:'dhcp'},
    {interface:'fibre',proto:'pppoe',up:true,metric:12,uptime:23,device:'eth0',l3_device:'pppoe-wan',
      'ipv4-address':[{address:'192.0.2.12',mask:24}],'dns-server':['1.1.1.1','1.1.1.1'],
      route:[{target:'0.0.0.0',mask:0}], data:{secret:'sensitive'}},
    {interface:'wan6',proto:'dhcpv6',up:true,metric:22,uptime:13,l3_device:'pppoe-wan',
      'ipv6-address':[{address:'2001:db8::12',mask:64}],'dns-server':['2001:db8::1'],
      route:[{target:'::',mask:0}]}
  ]},
  'network.device.status':{'pppoe-wan':{up:true,carrier:true,statistics:{rx_bytes:908765,tx_bytes:0}},
    ap0:{up:true},ap1:{up:true},down0:{up:false}},
  'iwinfo.devices':{devices:['ap0','ap1','ap2','sta0','down0','ap0']},
  'iwinfo.info':{
    ap0:{phy:'phy0',mode:'Master',ssid:'My SSID',frequency:2412,channel:1},
    ap1:{phy:'phy0',mode:'Master',ssid:'Guest',frequency:2412,channel:1},
    ap2:{phy:'phy1',mode:'Master',ssid:'Home six',frequency:5975,channel:5},
    sta0:{phy:'phy2',mode:'Client',ssid:'Upstream',frequency:5180,channel:36}},
  'iwinfo.assoclist':{ap0:{results:[{mac:'private-mac'},{mac:'private-mac-2'}]},ap1:{results:[]},ap2:{results:[{}]}},
  'luci-rpc.getDHCPLeases':{
    dhcp_leases:[{hostname:'printer',macaddr:'02:01:02:03:04:05',ipaddr:'192.168.1.5',expires:false}],
    dhcp6_leases:[{ip6addr:'2001:db8::22',ip6addrs:['2001:db8::22/128','2001:db8::23/128'],expires:0}]}
};
function mock(data) {
  const seen=[], calls=[];
  const adapter=factory({extend:o=>o},{declare:spec=>{
    seen.push(spec.object+'.'+spec.method);
    assert.equal(spec.reject,true);
    return async (...args)=>{
      const method=spec.object+'.'+spec.method;
      assert.equal((spec.params||[]).length,args.length);
      if(args.length) assert.deepEqual(spec.params,['device']);
      calls.push([method,...args].join(' '));
      let result=data[method];
      if(args.length)result=result?.[args[0]];
      if(result==null)throw Error('sensitive failure reason');
      return structuredClone(result);
    };
  }});
  return {adapter,seen,calls};
}
test('read-only ACL matches the declared RPC methods exactly',()=>{
  const {seen}=mock(payload);
  assert.deepEqual(Object.keys(acl),['luci-app-simplify']);
  const group=acl['luci-app-simplify'];
  assert.deepEqual(Object.keys(group).sort(),['description','read']);
  assert.deepEqual(Object.keys(group.read),['ubus']);
  const grants=Object.entries(group.read.ubus).flatMap(([o,methods])=>methods.map(m=>o+'.'+m)).sort();
  assert.deepEqual(seen.sort(),grants);
  assert.deepEqual(grants,['iwinfo.assoclist','iwinfo.devices','iwinfo.info','luci-rpc.getDHCPLeases','network.device.status','network.interface.dump','system.board','system.info']);
});
test('selects main-table defaults, keeps down WAN, prefers L3 counters and preserves zeroes',async()=>{
  const s=await mock(payload).adapter.read();
  assert.equal(s.firmware,'OpenWrt 25.12');
  assert.deepEqual(s.memory,{total:4096,available:1450,free:100,used:2646});
  assert.equal(s.uptime,0);assert.deepEqual(s.load,[1,0.5,0]);
  assert.ok(Number.isFinite(s.timestamp));
  assert.deepEqual(s.wan.map(w=>w.name),['fibre','wan6','wan']);
  assert.deepEqual(s.wan[0].dns,['1.1.1.1']);assert.deepEqual(s.wan[1].ipv6,['2001:db8::12']);
  assert.ok(s.wan[0].default4 && s.wan[1].default6);
  assert.equal(s.wan[0].rxBytes,908765);assert.equal(s.wan[0].txBytes,0);
  assert.equal(s.wan[2].up,false);assert.equal(s.wan[2].rxBytes,null);
  assert.equal(s.modem,null);assert.deepEqual(s.warnings,[]);
  assert.doesNotMatch(JSON.stringify(s),/private-mac|sensitive/);
});
test('queries active APs only, groups physical radios and distinguishes leases',async()=>{
  const {adapter,calls}=mock(payload);
  const s=await adapter.read();
  assert.deepEqual(s.wifi.map(w=>w.clientCount),[2,0,1]);
  assert.equal(s.wifi[2].band,'6 GHz');assert.equal(s.wifi[2].up,null);
  assert.equal(s.radios.length,2);assert.equal(s.radios[0].name,'phy0');
  assert.equal(s.leases.length,2);assert.equal(s.leases[0].expires,false);
  assert.equal(s.leases[1].expires,0);assert.deepEqual(s.leases[1].ips,['2001:db8::22','2001:db8::23']);
  assert.ok(!calls.includes('iwinfo.info down0'));assert.ok(!calls.includes('iwinfo.assoclist sta0'));
});
test('missing methods produce nulls and deduplicated warnings without raw error text',async()=>{
  const s=await mock({...payload,'iwinfo.assoclist':null,'luci-rpc.getDHCPLeases':null,'network.device.status':null}).adapter.read();
  assert.deepEqual(s.warnings,['iwinfo.assoclist','iwinfo.info','luci-rpc.getDHCPLeases','network.device.status']);
  assert.equal(s.wifi[0].clientCount,null);assert.deepEqual(s.leases,[]);
  assert.equal(s.wan[0].txBytes,null);assert.doesNotMatch(JSON.stringify(s),/sensitive/);
});
test('partial, empty and denied responses do not synthesize live data',async()=>{
  const s=await mock({'system.info':{memory:{total:100,free:20}},'network.interface.dump':{interface:[null,{}]}}).adapter.read();
  assert.equal(s.model,null);assert.equal(s.memory.used,80);
  assert.deepEqual(s.wan,[]);assert.deepEqual(s.wifi,[]);assert.deepEqual(s.load,[null,null,null]);
  await assert.rejects(mock({}).adapter.read(),/Router status unavailable/);
});
