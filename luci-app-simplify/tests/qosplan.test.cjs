'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/qosplan.js'),'utf8');
const {status,parse,plan,mbps,matches}=new Function('baseclass',src)({extend:x=>x});
const values=(changes={})=>({sqm:{eth1:{'.type':'queue','.name':'eth1',enabled:'0',interface:'eth1',download:'85000',upload:'10000',qdisc:'cake',script:'piece_of_cake.qos',
  qdisc_advanced:'0',qdisc_really_really_advanced:'0',linklayer:'none',use_mq:'0',ingress_ecn:'ECN',egress_ecn:'ECN',...changes}}});
const model=parse(values(),status('idle eth1\n'));
const draft={enabled:false,download:'85',upload:'10'};
test('default sqm-scripts config and running status',()=>{
  assert.ok(model.supported&&!model.enabled);
  assert.ok(matches(model,status('idle eth1')));
  assert.deepEqual(plan(model,draft),{rows:[],writes:[]});
  const active=parse(values({enabled:'1'}),status('active eth1 85000 10000'));
  assert.ok(matches(active,status('active eth1 85000 10000')));
  for(const raw of ['active eth1 85000 9000','active eth1 80000 10000','active eth0 85000 10000','idle eth1','partial'])
    assert.ok(!matches(active,status(raw)));
});
test('kbit precision, decimal separators and allowlisted writes',()=>{
  assert.equal(mbps('85001'),'85.001');
  const next=plan(model,{enabled:true,download:'85,123',upload:'0.064',interface:'br-lan',script:'custom.qos'});
  assert.deepEqual(next.writes,[{config:'sqm',id:'eth1',values:{enabled:'1',download:'85123',upload:'64'}}]);
  assert.equal(next.rows[1].after,'85.123 Mbps');
  assert.equal(next.rows[2].after,'0.064 Mbps');
  assert.equal(plan(model,{...draft,download:'10000'}).writes[0].values.download,'10000000');
  assert.equal(plan(model,{...draft,download:'85.0'}).rows.length,0);
});
test('rejects zero, out-of-range speeds and arbitrary numeric syntax',()=>{
  for(const key of ['download','upload'])
    for(const val of ['','0','-3','.05','0.063','10000.001','85.0001','1e2','85 Kbit','9\n',false,1])
      assert.throws(()=>plan(model,{...draft,[key]:val}),/speeds/);
  assert.throws(()=>plan(model,{...draft,enabled:'0'}));
});
test('only retargets the stock disabled queue on first use',()=>{
  const wan=status('idle pppoe-wan');
  const other=parse(values(),wan);
  assert.equal(plan(other,{...draft,enabled:true}).writes[0].values.interface,'pppoe-wan');
  assert.equal(parse(values({download:'85001'}),wan).supported,false);
  assert.equal(parse(values({enabled:'1'}),wan).supported,false);
});
test('declines unmanaged shapes and invalid queue status',()=>{
  const idle=status('idle eth1');
  const multi=values();multi.sqm.other=values().sqm.eth1;
  assert.equal(parse(multi,idle).supported,false);
  for(const fields of [{'interface':'br-lan'},{'download':'0'},{enabled:'true'},{use_mq:'1'},{linklayer:'atm'},{qdisc:'fq_codel'},{script:'custom.qos'},{eqdisc_opts:'nonstandard'}])
    assert.equal(parse(values(fields),idle).supported,false);
  for(const raw of [null,'active eth1 0 0','idle eth1 foo','idle br-lan','offload','stopped','conflict','partial','unknown','offline','unsupported','missing','idle ../oops']){
    assert.ok(status(raw).reason);
    assert.equal(parse(values(),status(raw)).supported,false);
  }
});
