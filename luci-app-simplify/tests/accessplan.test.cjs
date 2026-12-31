'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../files/www/luci-static/resources/simplify/accessplan.js'),'utf8');
const {parse,plan}=new Function('baseclass',source)({extend:x=>x});
const zones={l:{'.type':'zone',name:'lan'},w:{'.type':'zone',name:'wan'}};
const rule={id:'smo_ac_1234abcd6789',name:'Bedtime',mac:'02:11:22:33:44:ff',enabled:true,timed:true,start:'22:00',end:'07:00',op:'add'};
const init=parse({firewall:zones}),write=plan(init,rule).writes[0];
const load=(changes={})=>parse({firewall:{...zones,[rule.id]:{'.type':'rule',...write.values,...changes}}});
test('LAN to WAN only, overnight end is exclusive and name is stable',()=>{
  assert.deepEqual(write.values,{name:rule.name,src:'lan',dest:'wan',proto:'all',target:'REJECT',src_mac:'02:11:22:33:44:FF',enabled:'1',start_time:'22:00:00',stop_time:'06:59:59'});
  assert.equal(load().rules[0].end,rule.end);
  assert.equal(plan(init,{...rule,end:'00:00'}).writes[0].values.stop_time,'23:59:59');
});
test('Pause clears both time options and toggle preserves schedule',()=>{
  const edit=plan(load(),{...rule,op:'edit',timed:false}).writes[0].values;
  assert.equal(edit.start_time,'');assert.equal(edit.stop_time,'');
  assert.deepEqual(plan(load(),{op:'toggle',id:rule.id,enabled:false}).writes[0].values,{...write.values,enabled:'0'});
  assert.equal(plan(load(),{op:'delete',id:rule.id}).writes[0].op,'delete');
});
test('Already-managed sections, custom schedules and unmanaged names are protected',()=>{
  assert.throws(()=>plan(load(),rule));
  assert.throws(()=>plan(load(),{...rule,id:'smo_ac_fed123456789'}));
  for(const v of [{family:'ipv4'},{'.anonymous':true},{src:'guest'},{weekdays:'Monday'},{target:'ACCEPT'},{stop_time:'00:00:00'}]){
    assert.equal(load(v).skipped,1);
    assert.throws(()=>plan(load(v),{op:'delete',id:rule.id}));
  }
  assert.throws(()=>plan(parse({firewall:{}}),rule));
});
test('MAC, time, names, flags and scope reject malformed input',()=>{
  for(const v of [{id:'smo_123'},{id:'__proto__'},{mac:'01:11:22:33:44:55'},{mac:'00:00:00:00:00:00'},{mac:'*'},{name:'"unsafe"'},{name:''},{enabled:'1'},{start:'22:60'},{end:'24:00'},{end:'22:00'}])assert.throws(()=>plan(init,{...rule,...v}));
});
