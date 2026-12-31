'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const source=require('node:fs').readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/lanplan.js'),'utf8');
const {parse,plan,preview}=new Function('baseclass',source)({extend:value=>value});
const config=()=>({
  network:{lan:{'.type':'interface','.name':'lan',proto:'static',device:'br-lan',ipaddr:['192.168.1.1/24'],ip6assign:'60'},
    wan:{'.type':'interface',proto:'dhcp',password:'outside-secret'}},
  dhcp:{lan:{'.type':'dhcp','.name':'lan',interface:'lan',start:'100',limit:'150',leasetime:'12h',
    dhcpv4:'server',dhcpv6:'server',ra:'server',ra_flags:['other-config','managed-config']}}
});
const runtime=[{interface:'lan','ipv4-address':[{address:'192.168.1.1',mask:24}]},
  {interface:'wan','ipv4-address':[{address:'10.0.2.15',mask:24}]}];
const snapshot=()=>parse(config(),runtime);
test('VM shape gives sanitized flat values and no changes on resubmission',()=>{
  const s=snapshot();
  assert.equal(s.supported,true);assert.equal(s.ip,'192.168.1.1');assert.equal(s.mask,'255.255.255.0');
  assert.equal(s.start,'192.168.1.100');assert.equal(s.end,'192.168.1.249');
  assert.equal(s.enabled,true);assert.equal(s.lease,'12h');
  assert.doesNotMatch(JSON.stringify(s),/secret/);
  assert.deepEqual(plan(s,s),{rows:[],writes:[]});
});
test('CIDR list and IPv6 settings survive subnet move and DHCP off/on',()=>{
  const c=config(),s=parse(c,runtime);
  const projected=preview(s,{ip:'192.168.4.1'});
  assert.equal(projected.start,'192.168.4.100');assert.equal(projected.end,'192.168.4.249');
  const p=plan(s,{...projected,enabled:false});
  assert.deepEqual(p.writes,[{config:'network',id:'lan',values:{ipaddr:['192.168.4.1/24']}},
    {config:'dhcp',id:'lan',values:{dhcpv4:'disabled'}}]);
  assert.deepEqual(c,config());
  c.dhcp.lan.dhcpv4='disabled';
  assert.deepEqual(plan(parse(c,runtime),{enabled:true}).writes[0].values,{dhcpv4:'server'});
});
test('legacy scalar and netmask stay separate, native offsets work across /23',()=>{
  const c=config();Object.assign(c.network.lan,{ipaddr:'192.168.1.1',netmask:'255.255.255.0'});
  const p=plan(parse(c,runtime),{ip:'192.168.4.1',mask:'255.255.254.0',start:'192.168.4.250',end:'192.168.5.12',lease:'7d'});
  assert.deepEqual(p.writes[0].values,{ipaddr:'192.168.4.1',netmask:'255.255.254.0'});
  assert.deepEqual(p.writes[1].values,{start:'250',limit:'19',leasetime:'7d'});
  assert.ok(p.rows.every(r=>r.label && r.before && r.after));
});
test('reject bad addresses, masks, unusable hosts, out-of-range and reversed pools',()=>{
  for (const draft of [{ip:'192.168.1.100'},{ip:'192.168.1.255'},{ip:'192.168.1.0'},
    {ip:'192.168.01.1'},{ip:'224.1.1.1'},{ip:'10.0.0.301'},{mask:'255.0.255.0'},
    {mask:'255.255.255.254'},{mask:'255.255.255.128'},
    {start:'192.168.1.250'},{end:'192.168.1.255'},{start:'192.168.1.1'},
    {end:'192.168.2.5'},{enabled:'0'},{start:null}]) assert.throws(()=>plan(snapshot(),draft));
  assert.equal(plan(snapshot(),{end:'192.168.1.100'}).writes[0].values.limit,'1');
});
test('new subnet cannot overlap inactive, configured or runtime subnets',()=>{
  const c=config();
  c.network.guest={'.type':'interface',proto:'static',ipaddr:'172.16.4.1/23'};
  const s=parse(c,[...runtime,{interface:'vpn',inactive:{'ipv4-address':[{address:'192.168.40.21',mask:25}]}}]);
  for(const ip of ['10.0.2.1','172.16.5.1','192.168.40.1']) assert.throws(()=>plan(s,{ip}),/overlap/);
});
test('preserves fixed leases and revision detects stale configuration',()=>{
  const c=config();c.dhcp.pc={'.type':'host',ip:'192.168.1.10',mac:['02:01:02:03:04:05'],name:'Printer'};
  const s=parse(c,runtime);assert.equal(s.reservations.length,1);
  assert.throws(()=>plan(s,{ip:'192.168.1.10'}),/reservation/);
  assert.throws(()=>plan(s,{ip:'192.168.2.1'}),/reservation/);
  assert.throws(()=>plan(s,{start:'192.168.1.5'}),/reserved/);
  c.dhcp.pc.ip='192.168.1.110';const next=parse(c,runtime);assert.notEqual(s.revision,next.revision);
  assert.deepEqual(plan(next,{lease:'30m'}).writes[0].values,{leasetime:'30m'});
  c.dhcp.lan.limit='100';assert.notEqual(next.revision,parse(c,runtime).revision);
});
test('unsupported configurations fail closed without echoing configuration details',()=>{
  const c=config();
  for(const patch of [{ignore:'1'},{dhcpv4:'relay'},{dynamicdhcp:'0'},{netmask:'255.255.255.0'},{leasetime:'secret-input'}]){
    const s=parse({...c,dhcp:{lan:{...c.dhcp.lan,...patch}}},runtime);
    assert.equal(s.supported,false);assert.throws(()=>plan(s,{}));assert.doesNotMatch(JSON.stringify(s),/secret/);
  }
  c.network.lan.ipaddr.push('10.1.0.1/24');assert.equal(parse(c,runtime).supported,false);
  assert.equal(parse(config(),null).supported,false);
});
test('lease bounds and valid lifetime units',()=>{
  for(const lease of ['2m','120s','120','1h','365d','infinite']) assert.equal(plan(snapshot(),{lease}).writes[0].values.leasetime,lease);
  for(const lease of ['119s','999d','-3h','0','30min','',null]) assert.throws(()=>plan(snapshot(),{lease}));
});
