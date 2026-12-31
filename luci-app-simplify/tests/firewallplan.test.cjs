'use strict';
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict'),test=require('node:test');
const code=fs.readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/firewallplan.js'),'utf8');
const {parse,plan}=new Function('baseclass',code)({extend:x=>x});
const fixture=()=>({firewall:{
  cfg01e63d:{'.type':'defaults','syn_flood':'1',input:'REJECT',output:'ACCEPT',forward:'REJECT'},
  cfg02dc81:{'.type':'zone',name:'lan',network:['lan'],input:'ACCEPT',forward:'ACCEPT',output:'ACCEPT'},
  cfg03dc81:{'.type':'zone',name:'wan',network:['wan','wan6'],input:'REJECT',output:'ACCEPT',forward:'DROP',masq:'1',mtu_fix:'1'},
  cfg04ad58:{'.type':'forwarding',src:'lan',dest:'wan'},
  cfg0692bd:{'.type':'rule',name:'Allow-Ping',src:'wan',proto:'icmp',icmp_type:'echo-request',family:'ipv4',target:'ACCEPT'},
  cfg0a92bd:{'.type':'rule',name:'Allow-ICMPv6-Input',src:'wan',proto:'icmp',icmp_type:['echo-request','echo-reply'],family:'ipv6',target:'ACCEPT'}
}});
test('VM profile yields expected policies, forwarding and precise projected operations',()=>{
  const v=fixture(),s=parse(v);
  assert.ok(s.supported && s.syn && !s.invalid && s.wanEditable && s.ping);
  assert.deepEqual(s.zones[0].to,['wan']);
  assert.deepEqual(plan(s,{syn:true,ping:true,invalid:false,wanInput:'REJECT'}),{rows:[],writes:[]});
  const p=plan(s,{syn:false,invalid:true,ping:false,wanInput:'DROP'});
  assert.equal(p.rows.length,4);
  assert.deepEqual(p.writes,[
    {config:'firewall',id:'cfg01e63d',values:{syn_flood:'0',drop_invalid:'1'}},
    {config:'firewall',id:'cfg0692bd',values:{enabled:'0'}},
    {config:'firewall',id:'cfg03dc81',values:{input:'DROP'}}
  ]);
  assert.deepEqual(v,fixture());
  for(const w of p.writes)Object.assign(v.firewall[w.id],w.values);
  const after=parse(v);
  assert.notEqual(after.revision,s.revision);
  assert.deepEqual(plan(after,{ping:true,wanInput:'REJECT'}).writes.map(w=>w.values),[{enabled:'1'},{input:'REJECT'}]);
});
test('honours fw4 precedence when both protection options exist and uses the modern key when neither exists',()=>{
  const v=fixture(),d=v.firewall.cfg01e63d;
  d.synflood_protect='off';
  assert.equal(parse(v).syn,false);
  assert.deepEqual(plan(parse(v),{syn:true}).writes[0].values,{synflood_protect:'1'});
  delete d.synflood_protect;delete d.syn_flood;
  assert.deepEqual(plan(parse(v),{syn:true}).writes[0].values,{synflood_protect:'1'});
});
test('no changes to custom, duplicate, disabled-policy or inherited WAN zones',()=>{
  for(const override of [{input:'ACCEPT'},{input:undefined},{network:['wan','lan']},{device:['eth0']},{enabled:'0'},{forward:'ACCEPT'}]){
    const v=fixture();Object.assign(v.firewall.cfg03dc81,override);
    const s=parse(v);
    assert.equal(s.wanEditable,false);assert.equal(s.ping,null);
    assert.throws(()=>plan(s,{wanInput:'DROP'}));assert.throws(()=>plan(s,{ping:true}));
    assert.deepEqual(plan(s,{invalid:true}).writes[0].values,{drop_invalid:'1'});
  }
  const v=fixture();v.firewall.other={...v.firewall.cfg03dc81};
  assert.equal(parse(v).wanEditable,false);
});
test('cannot toggle other rules that share a name or broaden an IPv4 exception',()=>{
  for(const override of [{target:'DROP'},{family:'ipv6'},{dest:'lan'},{src_ip:'192.0.2.3'},{proto:['icmp','tcp']},{icmp_type:['echo-request','echo-reply']},{enabled:'maybe'}]){
    const v=fixture();Object.assign(v.firewall.cfg0692bd,override);
    assert.equal(parse(v).ping,null);
    assert.throws(()=>plan(parse(v),{ping:true}));
  }
  const v=fixture();v.firewall.another={...v.firewall.cfg0692bd};
  assert.equal(parse(v).ping,null);
  delete v.firewall.another;delete v.firewall.cfg0692bd;
  assert.equal(parse(v).ping,null);
});
test('reject unsupported changes and invalid defaults without leaking unselected configuration',()=>{
  const v=fixture();v.firewall.extra={'.type':'include',path:'private-script'};
  v.firewall.nat={'.type':'redirect',dest_ip:'private-target'};
  const s=parse(v);assert.equal(s.redirectCount,1);assert.doesNotMatch(JSON.stringify(s),/private-/);
  for(const draft of [{wanInput:'ACCEPT'},{wanInput:'drop'},{ping:'0'},{syn:1},{invalid:null},{forward:'ACCEPT'},{target:'ACCEPT'}])assert.throws(()=>plan(s,draft));
  v.firewall.cfg01e63d.drop_invalid='not-a-flag';
  assert.equal(parse(v).supported,false);assert.throws(()=>plan(parse(v),{syn:false}));
  v.firewall.second={'.type':'defaults'};assert.equal(parse(v).supported,false);
  assert.equal(parse({}).supported,false);
});
