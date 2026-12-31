'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const src = fs.readFileSync(path.resolve(__dirname,'../files/www/luci-static/resources/simplify/wanplan.js'),'utf8');
const {parse,plan} = new Function('baseclass',src)({extend:obj=>obj});
const wan = {'.type':'interface','.name':'wan',device:'eth1',proto:'dhcp'};
const lan = {'.type':'interface',device:'br-lan',proto:'static',ipaddr:'192.168.1.1/24'};
const link = {interface:'wan',device:'eth1',up:true,'ipv4-address':[{address:'10.0.2.15',mask:24}],
  route:[{target:'0.0.0.0',mask:0,nexthop:'10.0.2.2'}], 'dns-server':['10.0.2.3']};
const manual = {'.type':'route',interface:'wan',target:'0.0.0.0/0',gateway:'10.0.2.2'};
const fixed = {proto:'static',address:'10.0.2.40',prefix:'24',gateway:'10.0.2.2'};
const snap = (cfg={},other={},links=[link]) => parse({network:{wan:{...wan,...cfg},lan,...other}},links);
const change = (s,d) => plan(s,{...s,...d});
function write(s,d) {
  const {rows,writes} = change(s,d);
  assert.ok(rows.length && rows.every(r=>['label','before','after'].every(k=>typeof r[k]==='string')));
  assert.equal(writes.length,1);
  assert.equal(writes[0].config,'network');
  assert.equal(writes[0].id,'wan');
  return writes[0].values;
}

test('separate live lease and configured values, preserve input',()=>{
  const input = {network:{wan,lan}};
  const before = structuredClone([input,link]);
  const s = parse(input,[link]);
  assert.ok(s.supported);
  assert.equal(s.up,true);
  assert.equal(s.address,''); assert.equal(s.gateway,''); assert.equal(s.prefix,'');
  assert.equal(s.currentAddress,'10.0.2.15'); assert.equal(s.currentPrefix,'24');
  assert.equal(s.currentGateway,'10.0.2.2'); assert.deepEqual(s.currentDns,['10.0.2.3']);
  assert.deepEqual(s.dns,[]); assert.equal(s.metric,'0');
  assert.deepEqual(write(s,{metric:'9'}),{metric:'9'});
  assert.deepEqual([input,link],before);
  assert.throws(()=>change(s,{}),/No WAN/);
  assert.equal(snap({}, {}, []).up,null);
});
test('simple lab default route remains the only gateway',()=>{
  const s = snap({}, {lab_wan_default:manual});
  assert.equal(s.manualGateway,'10.0.2.2');
  assert.deepEqual(write(s,{metric:'8'}),{metric:'8'});
  assert.deepEqual(write(s,{...fixed,gateway:''}),{proto:'static',ipaddr:'10.0.2.40/24'});
  assert.deepEqual(write(s,fixed),{proto:'static',ipaddr:'10.0.2.40/24'});
  for(const d of [{...fixed,address:'10.0.3.10'},{...fixed,gateway:'10.0.2.9'},{proto:'pppoe'}])
    assert.throws(()=>change(s,d),/separate route/);
  const back = snap({proto:'static',ipaddr:'10.0.2.40/24'},{lab_wan_default:manual});
  assert.deepEqual(write(back,{proto:'dhcp'}),{proto:'dhcp',ipaddr:''});
});
test('convert DHCP to static CIDR, keeping overrides scoped to WAN',()=>{
  assert.deepEqual(write(snap(),{...fixed,prefix:'255.255.255.0',dnsMode:'custom',dns:['1.1.1.1']}),
    {proto:'static',ipaddr:'10.0.2.40/24',gateway:'10.0.2.2',dns:['1.1.1.1']});
  const s=snap({proto:'static',ipaddr:'10.0.2.40/24',gateway:'10.0.2.2',dns:'1.1.1.1'});
  assert.deepEqual(write(s,{address:'10.0.2.45'}),{ipaddr:'10.0.2.45/24'});
  assert.deepEqual(write(s,{proto:'dhcp'}),{proto:'dhcp',ipaddr:'',gateway:'',peerdns:'0'});
});
test('preserve split address and mask or remove both when leaving static mode',()=>{
  const s=snap({proto:'static',ipaddr:'10.0.2.40',netmask:'255.255.255.0',gateway:'10.0.2.2'});
  assert.equal(s.prefix,'24');
  assert.deepEqual(write(s,{prefix:'25'}),{netmask:'255.255.255.128'});
  assert.deepEqual(write(s,{address:'10.0.2.45'}),{ipaddr:'10.0.2.45'});
  assert.deepEqual(write(s,{proto:'dhcp'}),{proto:'dhcp',ipaddr:'',netmask:'',gateway:''});
});
test('reject invalid masks, ambiguous octets, unusable hosts and off-link gateways',()=>{
  const s=snap();
  for(const prefix of ['0','31','32','33','24.0','/24','255.255.0.255','255.255.255.1','025',null])
    assert.throws(()=>change(s,{...fixed,prefix}));
  for(const address of ['10.0.2.0','10.0.2.255','10.0.2.2','10.0.2.256','10.00.2.2','-1.0.2.40',
      '0.0.0.0','224.1.2.3','127.0.0.2','169.254.4.2','10.0.2.40 ',{},null])
    assert.throws(()=>change(s,{...fixed,address}));
  for(const gateway of ['10.0.2.40','10.0.2.0','10.0.2.255','10.0.3.10','',null])
    assert.throws(()=>change(s,{...fixed,gateway}));
});
test('overlap checks include static aliases, inactive addresses and live networks',()=>{
  const d={...fixed,address:'192.168.0.7',prefix:'23',gateway:'192.168.0.1'};
  assert.throws(()=>change(snap(),d),/overlap/);
  const alias={'.type':'interface',proto:'static',ipaddr:['172.17.1.1/24','10.0.2.127/26']};
  assert.throws(()=>change(snap({}, {alias}),fixed),/overlap/);
  const guest={interface:'guest','ipv4-address':[{address:'10.0.2.7',mask:28}]};
  for(const extra of [guest,{interface:'guest',inactive:guest}])
    assert.throws(()=>change(snap({}, {},[link,extra]),fixed),/overlap/);
});
test('strict metric and resolver limits, auto restoration and no implicit DNS changes',()=>{
  const s=snap();
  for(const metric of ['-1','65536','1.2','0x11','001','1e2','',100,null])
    assert.throws(()=>change(s,{metric}));
  assert.deepEqual(write(s,{metric:'65535'}),{metric:'65535'});
  for(const dns of [[],['1.1.1.1','1.1.1.1'],['127.0.0.1'],['0.0.0.0'],['::1'],['1.1.1.1','2.2.2.2','3.3.3.3','4.4.4.4'],'1.1.1.1',Array(2)])
    assert.throws(()=>change(s,{dnsMode:'custom',dns}));
  assert.deepEqual(write(s,{dnsMode:'custom',dns:['1.1.1.1','9.9.9.9']}),{dns:['1.1.1.1','9.9.9.9'],peerdns:'0'});
  const custom = snap({peerdns:'0',dns:'1.1.1.1 8.8.8.8'});
  assert.equal(custom.dnsMode,'custom');
  assert.deepEqual(write(custom,{metric:'2'}),{metric:'2'});
  assert.deepEqual(write(custom,{dnsMode:'auto'}),{dns:'',peerdns:''});
  assert.deepEqual(write(custom,{dns:['9.9.9.9']}),{dns:['9.9.9.9']});
});
test('PPPoE account and password never enter snapshot or review',()=>{
  const username=randomUUID(),password=randomUUID(),secret=randomUUID();
  const s=snap({proto:'pppoe',username,password},{other:{'.type':'custom',token:secret}},[{...link,data:{secret}}]);
  assert.ok(s.supported && s.hasUsername && s.hasPassword);
  assert.equal(s.username,''); assert.equal(s.password,'');
  for(const value of [username,password,secret]) assert.equal(JSON.stringify(s).includes(value),false);
  assert.deepEqual(write(s,{metric:'3'}),{metric:'3'});
  const replacement = randomUUID();
  assert.deepEqual(write(s,{password:replacement}),{password:replacement});
  const switched=change(s,{proto:'dhcp'});
  assert.deepEqual(switched.writes[0].values,{proto:'dhcp',username:'',password:''});
  const review=change(snap(),{proto:'pppoe',username,password});
  for(const value of [username,password,replacement])
    assert.equal(JSON.stringify([switched.rows,review.rows,change(s,{password:replacement}).rows]).includes(value),false);
  assert.deepEqual(review.writes[0].values,{proto:'pppoe',username,password});
});
test('PPPoE rejects incomplete and unsafe credentials without echoing values',()=>{
  const secret=randomUUID();
  for(const d of [{username:secret},{password:secret},{username:secret,password:' '},
     {username:secret,password:secret+'\n'},{username:secret,password:'🌍'.repeat(33)}])
    assert.throws(()=>change(snap(),{proto:'pppoe',...d}),e=>!e.message.includes(secret));
});
test('unsupported profiles stay read-only including ambiguous DNS and routes',()=>{
  for(const options of [{'.type':'device'},{'.name':'lan'},{'.anonymous':true},{device:'@lan'},
     {device:'lo'},{device:'br-lan'},{proto:'ncm'},{proto:'__proto__'},{disabled:'1'},
     {auto:'0'},{defaultroute:'0'},{ip4table:'200'},{service:'custom'},{peerdns:'0'},
     {dns:['1.1.1.1']},{ipaddr:'10.0.2.3'},{password:randomUUID()},
     {proto:'static',ipaddr:['10.0.2.40/24','10.0.2.90/24'],gateway:'10.0.2.2'}]) {
    const s=snap(options); assert.equal(s.supported,false); assert.throws(()=>change(s,{metric:'2'}));
  }
  for(const s of [parse({},[]),parse({network:{lan}},[]),parse({network:{wan}},null),
    snap({}, {},[link,link]),snap({}, {},[link,{...link,interface:'wan2'}]),
    snap({}, {a:manual,b:manual}),snap({}, {route:{...manual,table:'custom'}}),
    snap({}, {bridge:{'.type':'device',type:'bridge',ports:['eth1']}})])
    assert.equal(s.supported,false);
});
test('compare fresh configuration to reviewed revision without relying on moving counters',()=>{
  const s=snap();
  for(const next of [snap({metric:'3'}),snap({}, {lan:{...lan,ipaddr:'192.168.8.1/24'}}),
    snap({}, {extra:manual}),snap({}, {},[{...link,'ipv4-address':[{address:'10.0.2.14',mask:24}]}])])
    assert.throws(()=>plan(next,{...s,metric:'2'}),/Refresh/);
  assert.throws(()=>plan(s,{metric:'1'}),/Refresh/);
  assert.throws(()=>plan({...s,device:'eth2'},{...s,metric:'1'}),/Refresh/);
  assert.deepEqual(plan(snap({}, {},[{...link,uptime:9}]),{...s,metric:'1'}).writes[0].values,{metric:'1'});
});
