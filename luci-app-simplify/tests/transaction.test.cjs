'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const code=fs.readFileSync(path.resolve(__dirname,'../files/www/luci-static/resources/simplify/transaction.js'),'utf8');
const factory=new Function('baseclass','rpc','L','Date','globalThis',code);
const randomValue=()=>crypto.randomBytes(20).toString('hex');
const net=['network'], both=['network','dhcp'];
const wan=values=>({config:'network',id:'wan',values});
const lan=values=>({config:'network',id:'lan',values});
const pool=values=>({config:'dhcp',id:'lan',values});
const write=()=>[wan({metric:'44'})];
const writeBoth=()=>[lan({ipaddr:['192.0.2.2/24']}),pool({start:'51',limit:'91'})];
const clone=structuredClone;

function fixture(){
  const x={
    session:'current',now:1_000_000,blocked:new Set(),calls:[],reverted:[],staged:{},saved:null,
    values:{
      network:{
        wan:{'.name':'wan','.type':'interface',proto:'dhcp',metric:'5',dns:['192.0.2.53','192.0.2.54'],password:randomValue()},
        lan:{'.name':'lan','.type':'interface',ipaddr:['192.0.2.1/24']}
      },dhcp:{lan:{'.name':'lan','.type':'dhcp',start:'50',limit:'101'}},
      firewall:{
        cfg01e63d:{'.name':'cfg01e63d','.type':'defaults','.anonymous':true,synflood_protect:'1'},
        cfg02dc81:{'.name':'cfg02dc81','.type':'zone','.anonymous':true,name:'wan',input:'REJECT'},
        cfg03e40b:{'.name':'cfg03e40b','.type':'rule','.anonymous':true,enabled:'1'},
        cfg040103:{'.name':'cfg040103','.type':'redirect','.anonymous':true,enabled:'0',proto:['tcp','udp']},
        smo_existing:{'.name':'smo_existing','.type':'redirect',enabled:'0',name:'Existing'},
        other:{'.name':'other','.type':'include'}
      }
    }
  };
  const env={apply_rollback:90};
  const mock={
    'session.access':(...a)=>({access:!x.blocked.has(a.join('.'))}),
    'uci.get':pkg=>({values:x.values[pkg]}),
    'uci.changes':()=>({changes:x.staged}),
    'uci.add':(cfg,type,name,fields)=>{
      const out=x.staged[cfg]??=[];
      out.push(['set',name,type]);
      for(const [k,v] of Object.entries(fields)){
        if(Array.isArray(v))for(const item of v)out.push(['list-add',name,k,item]);
        else out.push(['set',name,k,v]);
      }
      x.onAdd?.(out);
      return {section:x.returnedName??name};
    },
    'uci.delete':(cfg,id)=>{
      const out=x.staged[cfg]??=[];
      out.push(['remove',id]);
      x.onDelete?.(out);
      return 0;
    },
    'uci.set':(cfg,id,values)=>{
      if(x.rejectSet===cfg)throw Error(x.values.network.wan.password);
      const out=x.staged[cfg]??=[];
      const old=x.values[cfg][id];
      for(const [k,v] of Object.entries(values)){
        if(Array.isArray(v)){
          if(k in old)out.push(['remove',id,k]);
          for(const item of v)out.push(['list-add',id,k,item]);
        }else if(v===''){
          if(k in old)out.push(['remove',id,k]);
        }else{
          if(Array.isArray(old[k]))out.push(['remove',id,k]);
          if(old[k]!==v)out.push(['set',id,k,v]);
        }
      }
      x.onSet?.(cfg,out,values);
      return 0;
    },
    'uci.apply':(timeout,checked)=>{
      x.applied={timeout,checked};x.saved=clone(x.staged);x.staged={};
      if(x.disconnect)throw Error(x.values.network.wan.password);
      return 0;
    },
    'uci.confirm':()=>{x.saved=null;return 0;},
    'uci.rollback':()=>{x.staged=clone(x.saved);x.onRestore?.(x.staged);return 0;},
    'uci.revert':cfg=>{x.reverted.push(cfg);delete x.staged[cfg];x.onRevert?.();return 0;}
  };
  const rpc={getSessionID:()=>x.session,declare:spec=>{
    const name=spec.object+'.'+spec.method;
    assert.ok(Object.hasOwn(mock,name)); assert.equal(spec.reject,true);
    assert.equal(spec.nobatch,true);
    if(name==='uci.add')assert.deepEqual(spec.params,['config','type','name','values']);
    if(name==='uci.delete')assert.deepEqual(spec.params,['config','section']);
    return async (...args)=>{x.calls.push(name);return clone(mock[name](...args));};
  }};
  x.tx=factory({extend:v=>v},rpc,{env},{now:()=>x.now},{crypto:crypto.webcrypto});
  return x;
}

test('read supplies the requested package only, on a live, authorised session',async()=>{
  const x=fixture();
  const read=await x.tx.read(net);
  assert.deepEqual(Object.keys(read.values),net);
  assert.equal(read.writable,true); assert.equal(read.pending,false);
  x.blocked.add('uci.network.write');
  assert.equal((await x.tx.read(net)).writable,false);
  x.blocked.add('uci.network.read');
  await assert.rejects(x.tx.read(net),/permissions/);
  x.session='0'.repeat(32);
  await assert.rejects(x.tx.read(net),/permissions/);
});
test('WAN stages the exact ordered DNS replacement, optional deletion and scalar edit',async()=>{
  const x=fixture(); await x.tx.read(net);
  const tx=await x.tx.apply(net,()=>[wan({dns:['192.0.2.55','192.0.2.56'],metric:'',peerdns:'0',proto:'dhcp',no_such_field:''})]);
  assert.deepEqual(x.saved.network,[
    ['remove','wan','dns'],['list-add','wan','dns','192.0.2.55'],['list-add','wan','dns','192.0.2.56'],
    ['remove','wan','metric'],['set','wan','peerdns','0']
  ]);
  assert.deepEqual(tx,{deadline:x.now+90000,timeout:90,canRollback:true});
  assert.deepEqual(x.applied,{timeout:90,checked:true});
  assert.equal(x.calls.includes('uci.confirm'),false);
  assert.equal((await x.tx.read(net)).writable,false);
  assert.equal(await x.tx.confirm(),true);
  await assert.rejects(x.tx.confirm(),/closed/);
});
test('supports first list, scalar to list, list to scalar, and deleting a list',async()=>{
  for(const [before,after,expected] of [
    [undefined,['192.0.2.99'],[['list-add','wan','dns','192.0.2.99']]],
    ['192.0.2.53',['192.0.2.99'],[['remove','wan','dns'],['list-add','wan','dns','192.0.2.99']]],
    [['192.0.2.53'],'192.0.2.99',[['remove','wan','dns'],['set','wan','dns','192.0.2.99']]],
    [['192.0.2.53'],"",[['remove','wan','dns']]]
  ]){
    const x=fixture();
    if(before===undefined)delete x.values.network.wan.dns;
    else x.values.network.wan.dns=before;
    await x.tx.read(net);
    await x.tx.apply(net,()=>[wan({dns:after})]);
    assert.deepEqual(x.saved.network,expected);
  }
});
test('rejects out-of-scope sections, multiple writes to the same option, bad values and no-ops',async()=>{
  const x=fixture(); await x.tx.read(net);
  for(const make of [
    ()=>[pool({start:'1'})],()=>[{...wan({x:'1'}),id:'new'}],
    ()=>[wan({'.type':'secret'})],()=>[wan({metric:10})],()=>[wan({dns:[]})],
    ()=>[wan({dns:['1','']})],()=>[wan({metric:'5'})],()=>[wan({x:'1'}),wan({x:'2'})],
    ()=>[wan({dns:'a\nb'})],()=>[],()=>[wan({dns:null})]
  ])await assert.rejects(x.tx.apply(net,make));
  await assert.rejects(x.tx.read(['other']));
  assert.equal(x.calls.includes('uci.set'),false);
});
test('planner sees a fresh read and its raw exceptions are suppressed',async()=>{
  const x=fixture();await x.tx.read(net);
  x.values.network.wan.metric='63';
  let seen;
  await assert.rejects(x.tx.apply(net,v=>{
    seen=v.network.wan.metric;
    throw Error(v.network.wan.password);
  }),e=>e.message.includes('Refresh')&&!e.message.includes(x.values.network.wan.password));
  assert.equal(seen,'63');
  assert.equal(x.calls.includes('uci.set'),false);
});
test('requires permission on every target and blocks other pending packages',async()=>{
  const x=fixture(); await x.tx.read(both);
  x.blocked.add('uci.dhcp.write');
  await assert.rejects(x.tx.apply(both,writeBoth),/permissions/);
  x.blocked.clear();
  x.staged.wireless=[['set','other','key',randomValue()]];
  await assert.rejects(x.tx.apply(both,writeBoth),/pending/);
  assert.equal((await x.tx.read(both)).pending,true);
  assert.equal(x.calls.includes('uci.set'),false);
  assert.deepEqual(x.reverted,[]);
});
test('foreign or reordered rows prevent both apply and destructive cleanup',async()=>{
  for(const sideEffect of [
    (x,ops)=>ops.reverse(),(x,ops)=>ops.push([...ops[0]]),
    x=>{x.staged.dhcp=[['set','lan','limit','100']];}
  ]){
    const x=fixture();await x.tx.read(net);x.onSet=(pkg,ops)=>sideEffect(x,ops);
    await assert.rejects(x.tx.apply(net,()=>[wan({dns:['192.0.2.1','192.0.2.2']})]),/stage/);
    assert.equal(x.calls.includes('uci.apply'),false);
    assert.deepEqual(x.reverted,[]);
  }
});
test('multiple packages verified together and reverted only when exactly restored',async()=>{
  const x=fixture();await x.tx.read(both);
  await x.tx.apply(both,writeBoth);
  assert.deepEqual(Object.keys(x.saved),both);
  assert.equal(await x.tx.rollback(),true);
  assert.deepEqual(x.reverted,both);
  assert.deepEqual(x.staged,{});
});
test('do not revert any package when a restored draft contains an unrelated secret',async()=>{
  const x=fixture();await x.tx.read(both);
  x.onRestore=staged=>staged.network[0][3]=randomValue();
  await x.tx.apply(both,()=>[wan({password:randomValue()}),pool({start:'100'})]);
  await x.tx.rollback();
  assert.deepEqual(x.reverted,[]);
  assert.equal((await x.tx.read(both)).pending,true);
});
test('recheck remaining edits before reverting the second package',async()=>{
  const x=fixture();await x.tx.read(both);await x.tx.apply(both,writeBoth);
  x.onRevert=()=>{x.staged.dhcp.push(['set','lan','other','new']);};
  await x.tx.rollback();
  assert.deepEqual(x.reverted,['network']);
  assert.equal(x.staged.dhcp.length,3);
});
test('an exact partial draft is cleaned up on second-package failure',async()=>{
  const x=fixture();await x.tx.read(both);x.rejectSet='dhcp';
  await assert.rejects(x.tx.apply(both,writeBoth),e=>e.message.includes('stage')&&!e.message.includes(x.values.network.wan.password));
  assert.deepEqual(x.reverted,['network']);
  assert.equal(x.calls.includes('uci.apply'),false);
});
test('automatic rollback expiry and session-bound confirmation',async()=>{
  const x=fixture();await x.tx.read(net);
  x.session='other';await assert.rejects(x.tx.apply(net,write),/Refresh/);
  x.session='current';await x.tx.apply(net,write);
  x.session='other';await assert.rejects(x.tx.confirm(),/permissions/);
  x.session='current';x.now+=91000;x.staged=clone(x.saved);
  await assert.rejects(x.tx.confirm(),/closed/);
  assert.equal((await x.tx.read(net)).pending,false);assert.deepEqual(x.reverted,net);
  assert.equal(x.calls.includes('uci.confirm'),false);
});
test('rollback unavailable and unknown apply acknowledgements never imply success',async()=>{
  const x=fixture();x.blocked.add('ubus.uci.rollback');
  await x.tx.read(net);
  const tx=await x.tx.apply(net,write);assert.equal(tx.canRollback,false);
  await assert.rejects(x.tx.rollback(),/timer/);
  const y=fixture();y.disconnect=true;await y.tx.read(net);
  await assert.rejects(y.tx.apply(net,write),/acknowledge/);
  await assert.rejects(y.tx.confirm(),/verified/);
  y.staged=clone(y.saved);y.now+=91000;
  assert.equal((await y.tx.read(net)).pending,true);assert.deepEqual(y.reverted,[]);
});
test('blocks concurrent applies and repeated writes before confirmation',async()=>{
  const x=fixture();await x.tx.read(net);
  const first=x.tx.apply(net,write);
  await assert.rejects(x.tx.apply(net,write),/Wait/);await first;
  await assert.rejects(x.tx.apply(net,write),/confirmation/);
  assert.equal(x.calls.filter(c=>c==='uci.apply').length,1);
});
test('a planner cannot create new sections, mutate the baseline or leak asynchronous failures',async()=>{
  const x=fixture();await x.tx.read(net);
  await assert.rejects(x.tx.apply(net,values=>{
    values.network.temp={};
    return [{config:'network',id:'temp',values:{proto:'dhcp'}}];
  }),/Refresh/);
  await assert.rejects(x.tx.apply(net,async values=>{throw Error(values.network.wan.password);}),
    e=>!e.message.includes(x.values.network.wan.password)&&e.message.includes('Refresh'));
  assert.equal(x.calls.includes('uci.set'),false);
});
test('the WAN and LAN planners can stage their reviewed diff from the immutable second read',async()=>{
  for(const side of ['wan','lan']){
    const file=path.resolve(__dirname,'../files/www/luci-static/resources/simplify/'+side+'plan.js');
    const planner=new Function('baseclass',fs.readFileSync(file,'utf8'))({extend:o=>o});
    const x=fixture(),names=side==='wan'?net:both;
    x.values.network.wan={'.type':'interface',device:'eth1',proto:'dhcp'};
    x.values.network.lan={'.type':'interface',device:'br-lan',proto:'static',ipaddr:['192.168.1.1/24']};
    x.values.dhcp.lan.interface='lan';
    const {values}=await x.tx.read(names);
    const snapshot=planner.parse(values,[]);
    assert.ok(snapshot.supported);
    const draft=side==='wan'?{...snapshot,dnsMode:'custom',dns:['192.0.2.53','192.0.2.54']}:
      {ip:'192.168.1.2',lease:'24h'};
    const review=planner.plan(snapshot,draft);
    await x.tx.apply(names,raw=>{
      const now=planner.parse(raw,[]);
      const next=planner.plan(now,draft);
      if(now.revision!==snapshot.revision||JSON.stringify(review.rows)!==JSON.stringify(next.rows))throw Error();
      return next.writes;
    });
    assert.deepEqual(Object.keys(x.saved),names);
    assert.equal(await x.tx.rollback(),true);
    assert.equal((await x.tx.read(names)).pending,false);
  }
});

// Matches 25.12.7 rpcd in a reverted, staging-only session.
const firewall=['firewall'];
const update=(id,values)=>({config:'firewall',id,values});
const create=(id='smo_disabled_probe_42')=>({
  config:'firewall',id,type:'redirect',op:'add',
  values:{enabled:'0',name:'demo',proto:['tcp','udp'],dest_ip:'192.0.2.122'}
});
const erase=id=>({config:'firewall',op:'delete',id});
const lifecycleCalls=x=>x.calls.filter(m=>['uci.set','uci.add','uci.delete','uci.apply','uci.revert'].includes(m));

test('firewall operations cannot share a network or DHCP transaction',async()=>{
  const x=fixture();
  for(const names of [['network','firewall'],['firewall','dhcp'],['firewall','firewall']])
    await assert.rejects(x.tx.read(names),/Refresh/);
  await x.tx.read(net);
  await assert.rejects(x.tx.apply(net,()=>[create()]));
  await assert.rejects(x.tx.apply(net,()=>[{...wan({metric:'10'}),op:'delete'}]));
  await assert.rejects(x.tx.apply(net,()=>[{...create(),config:'network'}]));
  await x.tx.read(firewall);
  await assert.rejects(x.tx.apply(firewall,write));
  assert.deepEqual(lifecycleCalls(x),[]);
});
test('named redirect addition uses the exact named-section set and ordered options',async()=>{
  const x=fixture();
  const result=await x.tx.read(firewall);
  assert.equal(result.writable,true);
  assert.equal(result.canAdd,true);
  assert.equal(result.canDelete,true);
  await x.tx.apply(firewall,()=>[create()]);
  const id='smo_disabled_probe_42';
  assert.deepEqual(x.saved.firewall,[
    ['set',id,'redirect'],['set',id,'enabled','0'],['set',id,'name','demo'],
    ['list-add',id,'proto','tcp'],['list-add',id,'proto','udp'],['set',id,'dest_ip','192.0.2.122']
  ]);
  assert.deepEqual(lifecycleCalls(x),['uci.add','uci.apply']);
  assert.equal(x.applied.checked,true);
  assert.equal(await x.tx.rollback(),true);
  assert.deepEqual(x.reverted,firewall);
});
test('existing anonymous and named redirect deletion uses section IDs',async()=>{
  for(const id of ['cfg040103','smo_existing']){
    const x=fixture();await x.tx.read(firewall);
    await x.tx.apply(firewall,()=>[erase(id)]);
    assert.deepEqual(x.saved.firewall,[['remove',id]]);
    assert.deepEqual(lifecycleCalls(x),['uci.delete','uci.apply']);
    assert.equal(await x.tx.confirm(),true);
  }
});
test('existing defaults, zone, rule and redirect option changes stay ordered',async()=>{
  const x=fixture();await x.tx.read(firewall);
  await x.tx.apply(firewall,()=>[
    update('cfg01e63d',{synflood_protect:'0'}),
    update('cfg02dc81',{input:'DROP'}),
    update('cfg03e40b',{enabled:'0'}),
    update('cfg040103',{proto:['udp']}),
    update('smo_existing',{name:'Updated'}),
  ]);
  assert.deepEqual(x.saved.firewall,[
    ['set','cfg01e63d','synflood_protect','0'],['set','cfg02dc81','input','DROP'],
    ['set','cfg03e40b','enabled','0'],['remove','cfg040103','proto'],
    ['list-add','cfg040103','proto','udp'],['set','smo_existing','name','Updated']
  ]);
  assert.equal(await x.tx.confirm(),true);
});
test('independent session rights for add and delete are rechecked before staging any change',async()=>{
  for(const [verb,act] of [['add',create()],['delete',erase('cfg040103')]]){
    const x=fixture();await x.tx.read(firewall);
    x.blocked.add('ubus.uci.'+verb);
    await assert.rejects(x.tx.apply(firewall,()=>[update('cfg03e40b',{enabled:'0'}),act]),/permissions/);
    assert.deepEqual(lifecycleCalls(x),[]);
    const state=await x.tx.read(firewall);
    assert.equal(state.writable,true);
    assert.equal(state.canAdd,verb!=='add');
    assert.equal(state.canDelete,verb!=='delete');
    await x.tx.apply(firewall,()=>[update('cfg03e40b',{enabled:'0'})]);
    assert.deepEqual(lifecycleCalls(x),['uci.set','uci.apply']);
  }
  const x=fixture();x.blocked.add('uci.firewall.write');
  const state=await x.tx.read(firewall);
  assert.equal(state.writable||state.canAdd||state.canDelete,false);
  await assert.rejects(x.tx.apply(firewall,()=>[create()]),/permissions/);
});
test('reject malformed or conflicting firewall section operations before writes',async()=>{
  const x=fixture();await x.tx.read(firewall);
  for(const writes of [
    [create('smo_existing')],[create('smo_')],[create('not_smo')],[create('smo_bad-id')],
    [{...create(),type:'rule'}],[{...create(),values:{}}],
    [{...create(),values:{'.type':'rule'}}],[create(),create()],
    [erase('cfg01e63d')],[erase('cfg02dc81')],[erase('cfg03e40b')],
    [erase('other')],[erase('missing')],[erase('@redirect[0]')],
    [erase('smo_existing'),erase('smo_existing')],
    [update('smo_existing',{name:'new'}),erase('smo_existing')],
    [erase('smo_existing'),update('smo_existing',{name:'new'})],
    [update('other',{enabled:'1'})],[update('missing',{name:'bad'})],
    [{...update('smo_existing',{name:'bad'}),op:'rename'}],
    [{...erase('cfg040103'),values:{enabled:'1'}}]
  ])await assert.rejects(x.tx.apply(firewall,()=>writes),/Refresh/);
  assert.deepEqual(lifecycleCalls(x),[]);
});
test('unexpected add or delete reply, malformed diff or foreign edits prevent checked apply',async()=>{
  for(const variant of ['reply','anonymous','reordered','delete','foreign']){
    const x=fixture();await x.tx.read(firewall);
    if(variant==='reply')x.returnedName='smo_wrong';
    if(variant==='anonymous')x.onAdd=ops=>{ops[0][0]='add';};
    if(variant==='reordered')x.onAdd=ops=>ops.reverse();
    if(variant==='foreign')x.onAdd=()=>{x.staged.network=[['set','wan','metric','70']];};
    if(variant==='delete')x.onDelete=ops=>{ops[0].push('enabled');};
    await assert.rejects(x.tx.apply(firewall,()=>[variant==='delete'?erase('cfg040103'):create()]),/stage/);
    assert.equal(x.calls.includes('uci.apply'),false);
    assert.deepEqual(x.reverted,[]);
  }
});

test('system transactions isolate package and restrict section types and fields',async()=>{
  const x=fixture(), names=['system'];
  x.values.system={cfg01:{'.type':'system',hostname:'Router'},ntp:{'.type':'timeserver',server:['0.pool.ntp.org']},t:{'.type':'timeserver'}};
  for(const combination of [['system','network'],['system','dhcp'],['firewall','system']])await assert.rejects(x.tx.read(combination));
  for(const [id,values] of [['cfg01',{enabled:'0'}],['cfg01',{hostname:['bad']}],['ntp',{server:'a'}],['ntp',{enable_server:'1'}],['t',{enabled:'0'}]]){
    await x.tx.read(names);
    await assert.rejects(x.tx.apply(names,()=>[{config:'system',id,values}]));
  }
  assert.ok(!x.calls.includes('uci.set'));
  await x.tx.read(names);
  await x.tx.apply(names,()=>[{config:'system',id:'cfg01',values:{hostname:'Home'}},{config:'system',id:'ntp',values:{server:['clock.example']}}]);
  assert.deepEqual(x.saved.system,[['set','cfg01','hostname','Home'],['remove','ntp','server'],['list-add','ntp','server','clock.example']]);
  await x.tx.rollback();
  assert.deepEqual(x.reverted,['system']);
});

test('SQM edits stay within an existing queue and the reviewed fields',async()=>{
  const x=fixture(),names=['sqm'];
  x.values.sqm={eth1:{'.type':'queue',enabled:'0'},defaults:{'.type':'global'}};
  const change=(id,values)=>({config:'sqm',id,values});
  for(const pkg of ['network','dhcp','firewall','system'])await assert.rejects(x.tx.read(['sqm',pkg]));
  for(const edit of [change('defaults',{enabled:'1'}),change('eth2',{enabled:'1'}),change('eth1',{eqdisc_opts:'x'}),
    change('eth1',{upload:['50']}),change('eth1',{interface:''}),{...change('eth1',{enabled:'1'}),op:'delete'}]){
    await x.tx.read(names);await assert.rejects(x.tx.apply(names,()=>[edit]));
  }
  assert.ok(!x.calls.includes('uci.set'));
  await x.tx.read(names);
  await x.tx.apply(names,()=>[change('eth1',{enabled:'1',download:'92000'})]);
  assert.deepEqual(x.saved.sqm,[['set','eth1','enabled','1'],['set','eth1','download','92000']]);
  await x.tx.rollback();
  assert.deepEqual(x.reverted,['sqm']);
});
test('Device restrictions only add named LAN-to-WAN reject rules',async()=>{
  const x=fixture(),names=['firewall'],id='smo_ac_aaaabbccdd33';
  const values={name:'Tablet',src:'lan',dest:'wan',target:'REJECT',proto:'all',src_mac:'02:11:22:33:44:55',enabled:'1'};
  const w={config:'firewall',id,type:'rule',op:'add',values};
  for(const edit of [{...w,id:'smo_custom'},...[
    {src:'wan'},{dest:'lan'},{proto:'tcp'},{target:'ACCEPT'},{src_mac:'00'},{ipset:'other'},{enabled:'yes'}
  ].map(changes=>({...w,values:{...values,...changes}}))]){
    await x.tx.read(names);await assert.rejects(x.tx.apply(names,()=>[edit]));
  }
  assert.ok(!x.calls.includes('uci.add'));
  await x.tx.read(names);await x.tx.apply(names,()=>[w]);
  assert.deepEqual(x.saved.firewall[0],['set',id,'rule']);
  await x.tx.rollback();
  assert.deepEqual(x.reverted,['firewall']);
});
