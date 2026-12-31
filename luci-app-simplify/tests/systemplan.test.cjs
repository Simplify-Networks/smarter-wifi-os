'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/systemplan.js'),'utf8');
const {parse,plan}=new Function('baseclass',source)({extend:x=>x});
const config=()=>({system:{
  cfg01e48a:{'.anonymous':true,'.name':'cfg01e48a','.type':'system',hostname:'OpenWrt',zonename:'UTC',timezone:'GMT0',
    ttylogin:'0',log_size:'128',notes:'private log details'},
  ntp:{'.type':'timeserver','.name':'ntp',enabled:'1',enable_server:'0',
    server:['0.openwrt.pool.ntp.org','1.openwrt.pool.ntp.org']},
  led:{'.type':'led',name:'Power indicator'}
}});
const zones={'Asia/Kuala_Lumpur':{tzstring:'<+08>-8'},'America/New_York':{tzstring:'EST5EDT,M3.2.0,M11.1.0'},
  'Asia/Corrupt':{tzstring:'\ninvalid'},'../path':{tzstring:'GMT0'}};
const service={enabled:true,running:true};
const snapshot=(values=config())=>parse(values,zones,service);
const draft=({hostname,zone,enabled,servers})=>({hostname,zone,enabled,servers});
function edit(s,changes){return plan(s,{...draft(s),...changes})}
test('OpenWrt defaults project only managed fields and protect unrelated options',()=>{
  const s=snapshot();
  assert.ok(s.supported&&s.enabled&&s.ntp&&s.dhcp);
  assert.equal(s.hostname,'OpenWrt');assert.equal(s.zone,'UTC');
  assert.doesNotMatch(JSON.stringify(s),/private log details|Power indicator|ttylogin|log_size/);
  assert.deepEqual(edit(s,{}),{rows:[],writes:[]});
  assert.deepEqual(edit(s,{hostname:'Lab-router',notes:'ignore',log_size:'0'}).writes,
    [{config:'system',id:'cfg01e48a',values:{hostname:'Lab-router'}}]);
});
test('Time zones use the router’s POSIX rule and preserve custom or legacy pairs',()=>{
  const s=snapshot();
  assert.deepEqual(Object.keys(s.known),['UTC','Asia/Kuala_Lumpur','America/New_York']);
  assert.deepEqual(edit(s,{zone:'Asia/Kuala_Lumpur',timezone:'malicious'}).writes,
    [{config:'system',id:'cfg01e48a',values:{zonename:'Asia/Kuala_Lumpur',timezone:'<+08>-8'}}]);
  const c=config();
  Object.assign(c.system.cfg01e48a,{zonename:'America/New York',timezone:'EST5EDT,M3.2.0,M11.1.0'});
  const legacy=snapshot(c);
  assert.equal(legacy.customZone,false);assert.deepEqual(edit(legacy,{}).writes,[]);
  assert.equal(edit(legacy,{zone:'UTC'}).writes[0].values.timezone,'GMT0');
  c.system.cfg01e48a.timezone='EST5EDT';
  const custom=snapshot(c);
  assert.ok(custom.customZone);assert.deepEqual(edit(custom,{hostname:'Lab'}).writes[0].values,{hostname:'Lab'});
  for(const zone of ['Asia/Corrupt','Europe/London','../path','constructor','__proto__','UTC\n',null])
    assert.throws(()=>edit(s,{zone}),/time zone/);
});
test('Invalid hostnames are rejected before any edits are planned',()=>{
  for(const hostname of ['','-router','router-','a..b','127.0.0.1','a'.repeat(64),'a b','bad\rhost','<script>','/tmp/a',null])
    assert.throws(()=>edit(snapshot(),{hostname}),/hostname/);
});
test('NTP toggles preserve peers, list writes are minimal, DHCP-only clears the option',()=>{
  const s=snapshot();
  assert.deepEqual(edit(s,{enabled:false}).writes,[{config:'system',id:'ntp',values:{enabled:'0'}}]);
  assert.deepEqual(edit(s,{servers:[]}).writes,[{config:'system',id:'ntp',values:{server:''}}]);
  const servers=['time.lan','192.0.2.4','2001:db8::5'];
  assert.deepEqual(edit(s,{servers}).writes,[{config:'system',id:'ntp',values:{server:servers}}]);
  assert.deepEqual(edit(s,{enabled:false,hostname:'Gateway'}).writes.map(w=>w.id),['cfg01e48a','ntp']);
  const c=config();
  c.system.ntp.enabled='0';c.system.ntp.use_dhcp='0';
  assert.throws(()=>edit(snapshot(c),{enabled:true,servers:[]}),/at least one/);
  assert.deepEqual(edit(snapshot(c),{enabled:true,servers}).writes[0].values,{enabled:'1',server:servers});
  assert.throws(()=>edit(snapshot(c),{servers}),/Enable/);
});
test('NTP rejects invalid, duplicate and unbounded peer entries',()=>{
  for(const bad of ['ntp://example.org','-p','<b>','host:123','123.456.7.8','001.2.3.4','2001::1::','safe\nother','',null])
    assert.throws(()=>edit(snapshot(),{servers:[bad]}),/one hostname/);
  assert.throws(()=>edit(snapshot(),{servers:['Host','host']}),/duplicate/);
  assert.throws(()=>edit(snapshot(),{servers:['2001:db8::1','2001:db8:0:0:0:0:0:1']}),/duplicate/);
  assert.throws(()=>edit(snapshot(),{servers:Array(17).fill('time.example')}),/16/);
});
test('Unrecognised time services are left alone while the router name remains editable',()=>{
  for(const change of [{enable_server:'1'},{enabled:'unknown'},{server:'untyped'},{'.type':'other'},{server:['invalid server']}]){
    const c=config();Object.assign(c.system.ntp,change);
    const s=snapshot(c);assert.ok(!s.ntp);
    assert.throws(()=>edit(s,{enabled:true}),/advanced/);
    assert.equal(edit(s,{hostname:'Router'}).writes.length,1);
  }
  assert.ok(!parse(config(),zones,{enabled:false}).ntp);
  const c=config();delete c.system.ntp;
  assert.ok(!snapshot(c).ntp);
});
test('Reject ambiguous system sections, and detect changes to review inputs only',()=>{
  const c=config(),rev=snapshot(c).revision;
  c.system.led.name='WAN';assert.equal(rev,snapshot(c).revision);
  c.system.ntp.enabled='0';assert.notEqual(rev,snapshot(c).revision);
  c.system.other={'.type':'system'};assert.equal(snapshot(c).supported,false);
  delete c.system.other;c.system.cfg01e48a['.name']='other';assert.equal(snapshot(c).supported,false);
  assert.equal(parse({},zones,service).supported,false);
});
