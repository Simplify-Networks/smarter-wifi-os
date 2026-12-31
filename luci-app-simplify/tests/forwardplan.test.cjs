'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.resolve(__dirname,'../files/www/luci-static/resources/simplify/forwardplan.js'),'utf8');
const {parse,plan} = new Function('baseclass',src)({extend:v=>v});
const zones = {
  lan_zone:{'.type':'zone',name:'lan',network:['lan']},
  wan_zone:{'.type':'zone',name:'wan',network:'wan wan6'}
};
const lan = {interface:'lan',up:true,'ipv4-address':[{address:'192.168.1.1',mask:24}]};
const wan = {interface:'wan',up:true,'ipv4-address':[{address:'10.0.2.15',mask:24}]};
const links=[lan,wan];
const id='smo_0123456789ab';
const input={op:'add',id,name:'Lab service 1',proto:'tcp',external:'45120',ip:'192.168.1.211',
  internal:'443',source:'',enabled:false};
const rule={'.type':'redirect',src:'wan',dest:'lan',target:'DNAT',family:'ipv4',
  name:input.name,proto:'tcp',src_dport:input.external,dest_ip:input.ip,dest_port:input.internal};
const snap=(items={},live=links)=>parse({firewall:{...zones,...items}},live);
const values=(s,d)=>plan(s,d).writes[0].values;
const add=(changes={},s=snap())=>plan(s,{...input,...changes});
test('single-host add projects only the supported UCI options and review fields',()=>{
  const s=snap();
  assert.equal(s.supported,true);
  assert.equal(s.lan,'192.168.1.1/24');
  const before=structuredClone(s);
  const result=add({device:'eth0',extra:'unexpected',src:'lan',proto:'tcp udp'},s);
  assert.deepEqual(s,before);
  assert.deepEqual(result.writes,[{config:'firewall',op:'add',id,type:'redirect',values:{
    name:input.name,proto:'tcp udp',src:'wan',dest:'lan',family:'ipv4',target:'DNAT',
    src_dport:'45120',dest_ip:input.ip,dest_port:'443',enabled:'0'
  }}]);
  assert.ok(result.rows.some(r=>r.after==='Any IPv4 address'));
  assert.ok(result.rows.some(r=>r.after==='Disabled'));
  for(const r of result.rows) for(const k of ['label','before','after']) assert.equal(typeof r[k],'string');
});
test('standard LuCI redirect, minimal updates, source deletion and no-op refusal',()=>{
  const s=snap({cfg01:{...rule,'.anonymous':true,proto:['udp','tcp'],src_ip:'192.0.2.0/24'}});
  assert.deepEqual(s.rules[0],{id:'cfg01',name:input.name,proto:'tcp udp',external:'45120',
    ip:input.ip,internal:'443',source:'192.0.2.0/24',enabled:true,editable:true,reason:''});
  assert.deepEqual(plan(s,{op:'edit',id:'cfg01',source:''}).writes,[{config:'firewall',id:'cfg01',values:{src_ip:''}}]);
  assert.deepEqual(values(s,{op:'edit',id:'cfg01',internal:'8443'}),{dest_port:'8443'});
  assert.throws(()=>plan(s,{op:'edit',id:'cfg01'}),/No port/);
  assert.throws(()=>plan(s,{op:'toggle',id:'cfg01',enabled:true}),/No port/);
});
test('toggle and delete need no draft data and cannot change another field',()=>{
  const s=snap({existing:rule});
  assert.deepEqual(values(s,{op:'toggle',id:'existing',enabled:false,ip:'127.0.0.1'}),{enabled:'0'});
  const removal=plan(s,{op:'delete',id:'existing'});
  assert.deepEqual(removal.writes,[{config:'firewall',op:'delete',id:'existing'}]);
  assert.ok(removal.rows.some(r=>r.before===input.ip));
  assert.throws(()=>plan(s,{op:'toggle',id:'existing',enabled:'0'}));
});
test('implicit protocol and LAN port follow OpenWrt defaults until an explicit edit',()=>{
  const s=snap({existing:{...rule,proto:undefined,dest_port:undefined}});
  assert.equal(s.rules[0].proto,'tcp udp');
  assert.equal(s.rules[0].internal,'45120');
  assert.deepEqual(values(s,{op:'edit',id:'existing',external:'45121'}),{src_dport:'45121',dest_port:'45120'});
});
test('validate WAN and LAN ports and equal-length ranges',()=>{
  const item=add({external:'45000-45004',internal:'25000-25004',source:'198.51.100.0/24',proto:'udp'});
  assert.equal(item.writes[0].values.src_ip,'198.51.100.0/24');
  assert.equal(item.writes[0].values.dest_port,'25000-25004');
  for(const v of ['',0,123,'0','-1','080',' 8','2.3','800-3','1-','1:2','234 567','65536','65535-65536','*',[]]) {
    assert.throws(()=>add({external:v}));
    assert.throws(()=>add({internal:v}));
  }
  assert.doesNotThrow(()=>add({external:'65535',internal:'1'}));
  assert.throws(()=>add({external:'45000-45003',internal:'9000-9002'}),/same number/);
  for(const external of ['22','23','80','443','8080','8443'])
    assert.throws(()=>add({external}),/management/);
  assert.throws(()=>add({external:'8079-8081',internal:'8000-8002'}),/management/);
});
test('guard LAN hosts and canonical source restrictions',()=>{
  for(const ip of ['192.168.1.1','192.168.1.0','192.168.1.255','192.168.2.2','192.168.01.4',
      '192.168.1.257','192.168.1.50/24','localhost','::1',null])
    assert.throws(()=>add({ip}),/LAN/);
  for(const source of ['10.0.0.01','10.0.0.1/24','10.0.0.0/33','0.0.0.0/0','10.0.0.1/','10.0.0.0/8/8',
     '127.0.0.1','224.1.1.1','::1','!10.2.3.4','10.0.0.1\n',[]])
    assert.throws(()=>add({source}),/IPv4/);
  for(const source of ['198.51.100.7','192.0.2.0/24','10.0.0.1/32'])
    assert.equal(add({source}).writes[0].values.src_ip,source);
});
test('unsupported zones and ambiguous subnets still show all redirects',()=>{
  const unsupported=[
    snap({lan_zone:null,existing:rule}),snap({wan_zone:{...zones.wan_zone,network:'wwan'},existing:rule}),
    snap({wan_zone:{...zones.wan_zone,family:'ipv6'},existing:rule}),
    snap({duplicate:zones.lan_zone,existing:rule}),snap({existing:rule},null),snap({existing:rule},[lan,lan]),
    snap({existing:rule},[{...lan,up:false}]),snap({existing:rule},[{...lan,'ipv4-address':[{address:'192.168.1.1',mask:31}]}]),
    snap({existing:rule},[lan,{...wan,'ipv4-address':[{address:'192.168.1.4',mask:24}]}])
  ];
  for(const s of unsupported) {
    assert.equal(s.supported,false);assert.equal(s.rules.length,1);assert.equal(s.rules[0].editable,false);
    assert.throws(()=>plan(s,{op:'delete',id:'existing'}));
  }
  assert.equal(parse(null,null).supported,false);
});
test('protocol overlap includes range edges, advanced rules and implicit all-port matches',()=>{
  const s=snap({existing:{...rule,src_dport:'45119-45121',dest_port:'3000-3002',src_ip:'192.0.2.0/24'}});
  for(const external of ['45119','45120','45121']) for(const proto of ['tcp','tcp udp'])
    assert.throws(()=>add({external,proto,source:'198.51.100.0/24',enabled:true},s),/already/);
  assert.doesNotThrow(()=>add({proto:'udp',enabled:true},s));
  assert.doesNotThrow(()=>add({enabled:true,external:'45122'},s));
  assert.doesNotThrow(()=>add({enabled:false},s));
  for(const override of [{src_dport:undefined},{proto:'all'},{src_dport:'45118:45125'}, {src_mac:'00:00:00:00:00:01'},
      {src_dport:'service_name'},{proto:['tcp','udp']}])
    assert.throws(()=>add({enabled:true},snap({custom:{...rule,...override}})),/already/);
  for(const override of [{src:'guest'},{family:'ipv6'},{target:'SNAT'},{enabled:'0'},{proto:'icmp'}])
    assert.doesNotThrow(()=>add({enabled:true},snap({custom:{...rule,...override}})));
});
test('enabling and editing recheck conflicts, while disabling and deleting remain possible',()=>{
  const s=snap({a:rule,b:{...rule,enabled:'0'},c:{...rule,src_dport:'45555'}});
  assert.throws(()=>plan(s,{op:'toggle',id:'b',enabled:true}),/already/);
  assert.throws(()=>plan(s,{op:'edit',id:'c',external:'45120'}),/already/);
  assert.deepEqual(values(s,{op:'edit',id:'a',name:'Updated'}),{name:'Updated'});
  assert.doesNotThrow(()=>plan(s,{op:'toggle',id:'a',enabled:false}));
  assert.doesNotThrow(()=>plan(s,{op:'delete',id:'a'}));
});
test('advanced rules are visible, sanitized, and protected from every operation',()=>{
  for(const override of [{reflection:'0'},{src_dip:'198.51.100.1'},{extra:'private-data'},{target:'SNAT'},
    {src:'guest'},{dest:'dmz'},{proto:'all'},{family:'ipv6'},{dest_ip:'192.168.1.1'},
    {dest_port:'5-9'},{name:'<img onerror=1>'},{src_ip:'!10.0.0.0/8'},{src_dport:'80'}]) {
    const s=snap({existing:{...rule,...override}});
    assert.equal(s.rules.length,1);
    assert.equal(s.rules[0].editable,false);
    assert.ok(!/private-data|<img/.test(JSON.stringify(s)));
    for(const op of ['toggle','edit','delete'])
      assert.throws(()=>plan(s,{op,id:'existing',enabled:false}),/LuCI/);
  }
});
test('reject unsafe IDs, duplicate section IDs, invalid names, stale drafts and malformed actions',()=>{
  for(const id of ['wan_zone','smo_123','smo_0123456789AB','__proto__','@redirect[0]','<b>',undefined])
    assert.throws(()=>add({id}));
  assert.throws(()=>add({},snap({[id]:{'.type':'rule'}})));
  for(const name of ['','  ','é'.repeat(67),'<script>','a\nb','x'.repeat(65),'Name"','a\u202eb'])
    assert.throws(()=>add({name}));
  for(const patch of [{proto:'all'},{enabled:'true'},{op:'set'},{revision:'stale'}])
    assert.throws(()=>add(patch));
  const s=snap({existing:rule});
  s.rules[0].external='20000';
  assert.throws(()=>plan(s,{op:'delete',id:'existing'}),/Refresh/);
  const changed=snap({existing:{...rule,src_dport:'45121'}});
  assert.throws(()=>add({revision:s.revision},changed),/Refresh/);
});
test('WAN input exceptions protect custom router ports without blocking unrelated mappings',()=>{
  const service={'.type':'rule',src:'wan',target:'ACCEPT',proto:'tcp',dest_port:['45120','45678']};
  const s=snap({service});
  assert.throws(()=>add({enabled:true},s),/router service/);
  assert.doesNotThrow(()=>add({enabled:true,proto:'udp'},s));
  for(const override of [{enabled:'0'},{dest:'lan'},{src:'lan'},{family:'ipv6'},{proto:'icmp'}])
    assert.doesNotThrow(()=>add({enabled:true},snap({service:{...service,...override}})));
});
