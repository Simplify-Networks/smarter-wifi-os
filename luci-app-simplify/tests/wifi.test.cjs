'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const load = name => fs.readFileSync(path.resolve(__dirname,'../files',name),'utf8');
const moduleFn = new Function('baseclass','rpc','L',load('www/luci-static/resources/simplify/wifi.js'));
const acl = JSON.parse(load('usr/share/rpcd/acl.d/luci-app-simplify-wifi.json'));
const generated = () => require('node:crypto').randomBytes(12).toString('hex');
function context(){
  const x={session:'demo',grants:new Set(),staged:{},log:[],writes:[],acs:true,sae:true,
    config:{
      radio0:{'.type':'wifi-device',band:'2g',channel:'6',disabled:'0'},
      ap0:{'.type':'wifi-iface',device:'radio0',mode:'ap',ssid:'Home',encryption:'psk2',key:generated(),disabled:'0'}
    }};
  const mock={
    'session.access':(...a)=>({access:!x.grants.has(a.join('.'))}),
    'uci.get':()=>({values:x.config}),
    'uci.changes':()=>({changes:x.staged}),
    'uci.set':(file,sid,values)=>{
      if(x.failSet===sid) throw Error(generated());
      x.writes.push([file,sid,Object.keys(values)]);
      for (const [key,value] of Object.entries(values)) (x.staged[file]??=[]).push(['set',sid,key,value]);
      if(x.race) x.staged.network=[['set','lan','proto','dhcp']];
      return 0;
    },
    'uci.revert':file=>{delete x.staged[file];return 0;},
    'uci.apply':(timeout,checked)=>{
      if(x.failApply) throw Error(generated());
      x.applied={timeout,checked}; x.staged={}; return 0;
    },
    'uci.rollback':()=>0,'uci.confirm':()=>0,
    'iwinfo.phyname':()=>({phyname:'phy0'}),
    'luci-rpc.getWirelessDevices':()=>({}),
    'network.device.status':device=>x.link??{present:true,up:device==='phy0-ap0',carrier:true},
    'iwinfo.devices':()=>({devices:['phy0-ap0','phy0-sta0']}),
    'iwinfo.assoclist':()=>({results:[{},{}]}),
    'iwinfo.info':device=>({mode:device==='phy0-ap0'?'Master':'Client',ssid:'Home',phy:'phy0',channel:6}),
    'iwinfo.freqlist':()=>({results:[
      {band:2,channel:1},{band:2,channel:6},{band:2,channel:11},{band:5,channel:36},
      {band:2,channel:2,restricted:true},{band:2,channel:3,no_ir:true},{band:2,channel:4,disabled:true}]})
  };
  const rpc={getSessionID:()=>x.session,declare:spec=>{
    const name=spec.object+'.'+spec.method;
    assert.ok(Object.hasOwn(mock,name));
    assert.equal(spec.reject,true);
    return async (...args)=>{ x.log.push(name);return structuredClone(mock[name](...args)); };
  }};
  x.adapter=moduleFn({extend:o=>o},rpc,{env:{apply_rollback:45},hasSystemFeature:(s,k)=>x[k]});
  return x;
}
test('ACL limits additional writes to rollback and revert without granting config access',()=>{
  assert.deepEqual(acl,{'luci-app-simplify-wifi':{description:acl['luci-app-simplify-wifi'].description,
    read:{ubus:{iwinfo:['freqlist','phyname']}},write:{ubus:{uci:['rollback','revert']}}}});
});
test('AP selection, client telemetry, runtime channel and filtered capabilities',async()=>{
  const x=context();
  const {aps,writable}=await x.adapter.load();
  assert.equal(writable,true);
  const a=aps[0];
  assert.equal(a.device,'phy0-ap0');
  assert.equal(a.enabled,true); assert.equal(a.up,true);
  assert.equal(a.band,'2.4 GHz'); assert.equal(a.clientCount,2);assert.equal(a.activeChannel,6);
  assert.deepEqual(a.channels,['6','auto','1','11']);
  assert.deepEqual(a.securityOptions,['psk2','sae-mixed','sae']);
  assert.equal(a.hasKey,true); assert.equal(JSON.stringify(aps).includes(x.config.ap0.key),false);
  x.config.sta={'.type':'wifi-iface',device:'radio0',mode:'sta'};
  const withSta=await x.adapter.load();
  assert.equal(withSta.aps.length,1);
  assert.deepEqual(withSta.aps[0].channels,['6']);
  assert.equal(withSta.aps[0].peers,1);
});
test('a configured access point cannot report on air when its interface is absent or down',async()=>{
  for (const link of [{present:false},{present:true,up:false},{up:true,carrier:false},{}]){
    const x=context();
    x.link=link;
    const a=(await x.adapter.load()).aps[0];
    assert.equal(a.enabled,true);
    assert.equal(a.up,Object.keys(link).length?false:null);
    assert.equal(a.activeChannel,null);
    if(a.up===false)assert.equal(a.clientCount,null);
    assert.equal(x.writes.length,0);
  }
});
test('unavailable features, unsupported modes and absent access points',async()=>{
  const x=context(); x.sae=false; x.acs=false;
  const a=(await x.adapter.load()).aps[0];
  assert.equal(a.channels.includes('auto'),false);
  assert.deepEqual(a.securityOptions,['psk2']);
  x.config.ap0.encryption='wpa2';
  assert.equal((await x.adapter.load()).aps[0].editable,false);
  assert.throws(()=>x.adapter.review('ap0',{security:'psk2'}),/LuCI/);
  x.config.ap0.mode='mesh';
  assert.equal((await x.adapter.load()).aps.length,0);
});
test('validation blocks invalid SSIDs, passphrases, flags and channel selections without staging',async()=>{
  const x=context(); await x.adapter.load();
  for(const draft of [{ssid:''},{ssid:'   '},{ssid:'🦜'.repeat(9)},{ssid:'a\nb'},{password:'a'.repeat(7)},
    {password:'x'.repeat(64)},{security:'none'},{security:'sae'}, {channel:'2'}, {hidden:'0'}, {enabled:1}, {}])
    assert.throws(()=>x.adapter.review('ap0',draft));
  assert.equal(x.adapter.review('ap0',{ssid:'🦜'.repeat(8)}).length,1);
  assert.equal(x.writes.length,0);
});
test('redacted security review, only checked apply, explicit confirmation',async()=>{
  const x=context(); await x.adapter.load();
  const draft={ssid:'Updated',security:'sae',password:generated(),channel:'11',hidden:true};
  const review=x.adapter.review('ap0',draft);
  assert.equal(review.length,5);
  for(const secret of [draft.password,x.config.ap0.key]) assert.equal(JSON.stringify(review).includes(secret),false);
  assert.equal(x.writes.length,0);
  const tx=await x.adapter.apply('ap0',draft);
  assert.equal(tx.timeout,90); assert.ok(tx.deadline>Date.now());
  assert.deepEqual(x.writes,[['wireless','ap0',['ssid','hidden','encryption','ieee80211w','key']],['wireless','radio0',['channel']]]);
  assert.deepEqual(x.applied,{timeout:90,checked:true});
  assert.equal(x.log.includes('uci.confirm'),false);
  assert.equal((await x.adapter.load()).writable,false);
  assert.equal(await x.adapter.confirm(),true);
  await assert.rejects(x.adapter.confirm(),/closed/);
});
test('permissions and pre-existing changes are rechecked without erasing other work',async()=>{
  const x=context(); await x.adapter.load();
  x.grants.add('uci.wireless.write');
  await assert.rejects(x.adapter.apply('ap0',{ssid:'Next'}),/access/);
  x.grants.clear();
  x.staged.dhcp=[['add','guest','host']];
  await assert.rejects(x.adapter.apply('ap0',{ssid:'Next'}),/pending/);
  assert.equal((await x.adapter.load()).pending,true);
  assert.equal(x.writes.length,0);
  x.staged={}; x.grants.add('uci.wireless.read');
  await assert.rejects(x.adapter.load(),/access/);
  assert.equal(x.log.includes('uci.revert'),false);
});
test('reject stale values, another session and access changes',async()=>{
  const x=context(); const data=await x.adapter.load(); data.aps[0].ssid='mutated';
  assert.equal(x.adapter.review('ap0',{ssid:'Next'})[0].before,'Home');
  x.config.ap0.ssid='External';
  await assert.rejects(x.adapter.apply('ap0',{ssid:'Next'}),/Refresh/);
  x.session='new';
  assert.throws(()=>x.adapter.review('ap0',{hidden:true}),/access/);
  assert.equal(x.writes.length,0);
});
test('do not change other interfaces when turning a radio on or off',async()=>{
  const x=context(); x.config.radio0.disabled='1';
  const a=(await x.adapter.load()).aps[0]; assert.equal(a.enabled,false);
  await x.adapter.apply('ap0',{enabled:true});
  assert.deepEqual(x.writes,[['wireless','radio0',['disabled']]]);
  assert.equal(await x.adapter.rollback(),true);
  x.config.other={'.type':'wifi-iface',mode:'sta',device:'radio0'};
  const b=(await x.adapter.load()).aps[0]; assert.equal(b.canEnableRadio,false);
  assert.throws(()=>x.adapter.review('ap0',{enabled:true}),/another interface/);
});
test('concurrent edits prevent apply, discard only a verified partial draft',async()=>{
  const x=context(); await x.adapter.load(); x.race=true;
  await assert.rejects(x.adapter.apply('ap0',{hidden:true}),/stage/);
  assert.equal(x.log.includes('uci.apply'),false);
  assert.equal(x.log.includes('uci.revert'),false);
  const y=context(); await y.adapter.load(); y.failSet='radio0';
  await assert.rejects(y.adapter.apply('ap0',{ssid:'Next',channel:'1'}),/stage/);
  assert.equal(y.log.includes('uci.apply'),false);
  assert.equal(y.log.includes('uci.revert'),true);
});
test('acknowledgement loss never triggers automatic confirmation',async()=>{
  const x=context(); await x.adapter.load(); x.failApply=true;
  await assert.rejects(x.adapter.apply('ap0',{ssid:'Next'}),/acknowledge/);
  await assert.rejects(x.adapter.confirm(),/verified/);
  assert.equal(x.log.includes('uci.confirm'),false);
});
test('confirmation and rollback are scoped to the initiating session and permissions',async()=>{
  const x=context(); await x.adapter.load();
  await x.adapter.apply('ap0',{enabled:false});
  x.session='different';
  await assert.rejects(x.adapter.confirm(),/access/);
  x.session='demo'; x.grants.add('ubus.uci.rollback');
  await assert.rejects(x.adapter.rollback(),/timer/);
  assert.equal(x.log.includes('uci.rollback'),false);
});
test('6 GHz limits, existing security and management-frame policy are preserved',async()=>{
  const x=context();
  x.config.radio0.band='6g';
  x.config.ap0.encryption='sae';
  x.config.ap0.ieee80211w='2';
  assert.deepEqual((await x.adapter.load()).aps[0].securityOptions,['sae']);
  assert.throws(()=>x.adapter.review('ap0',{security:'psk2',password:generated()}),/supported/);
  x.config.radio0.band='5g'; await x.adapter.load();
  await x.adapter.apply('ap0',{security:'sae-mixed',password:generated()});
  assert.deepEqual(x.writes[0][2],['encryption','key']);
});
test('open disabled network requires a protected mode before enabling',async()=>{
  const x=context();
  x.config.ap0.disabled='1'; x.config.ap0.encryption='none'; delete x.config.ap0.key;
  const data=await x.adapter.load();
  assert.equal(data.aps[0].enabled,false);
  assert.throws(()=>x.adapter.review('ap0',{enabled:true}),/WPA/);
  await x.adapter.apply('ap0',{enabled:true,security:'psk2',password:generated()});
  assert.deepEqual(x.writes[0][2],['disabled','encryption','key']);
});
test('undo discards only an exact replay of this session’s rolled-back changes',async()=>{
  for (const other of [false,true]) {
    const x=context(); await x.adapter.load();
    const draft={ssid:'Lab',password:generated()};
    await x.adapter.apply('ap0',draft);
    x.staged.wireless=[['set','ap0','ssid','Lab'],['set','ap0','key',other?generated():draft.password]];
    await x.adapter.rollback();
    assert.equal(x.log.includes('uci.revert'),!other);
    assert.equal((await x.adapter.load()).pending,other);
  }
});
