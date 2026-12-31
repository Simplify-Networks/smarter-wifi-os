// Authenticated LuCI transaction doubles. No network, provider or router access.
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {readFileSync}=require('node:fs');
const {randomBytes}=require('node:crypto');
const adapter=new Function('baseclass','rpc','L','location',
  readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/wifi.js'),'utf8'));
const secret=()=>randomBytes(12).toString('hex');
const clone=structuredClone;
const radios=[
  {id:'ap24',radio:'radioA',device:'phy2-ap0',band:'2.4GHz',uciBand:'2g',frequency:2437,bssid:'02:61:0D:95:EF:01'},
  {id:'ap5',radio:'radioB',device:'phy9-ap0',band:'5GHz',uciBand:'5g',frequency:5180,bssid:'02:49:33:52:EF:19'},
  {id:'ap6',radio:'radioC',device:'phy3-ap0',band:'6GHz',uciBand:'6g',frequency:5975,bssid:'02:73:FC:99:EF:A1'}
];
function fixture({count=2,protocol='https:'}={}){
  const x={sid:'session-A',denied:new Set(),calls:[],staged:{},config:{},wireless:{},live:{},down:new Set()};
  const active=radios.slice(0,count);
  for(const {id,radio,device,uciBand,frequency,bssid} of active){
    x.config[radio]={'.type':'wifi-device',type:'mac80211',band:uciBand,channel:'auto'};
    x.config[id]={'.type':'wifi-iface',mode:'ap',device:radio,ssid:'Identical',network:'lan',
      encryption:uciBand==='6g'?'sae':'psk2',key:secret(),hidden:'0'};
    x.wireless[radio]={up:true,pending:false,disabled:false,interfaces:[{section:id,ifname:device}]};
    x.live[device]={mode:'Master',ssid:x.config[id].ssid,frequency,bssid:bssid.toLowerCase()};
  }
  x.config.smo_guest={'.type':'wifi-iface',mode:'ap',device:'radioA',ssid:'Guest',encryption:'psk2',network:'guest',key:secret()};
  x.config.link={'.type':'wifi-iface',mode:'mesh',device:'radioB',mesh_id:'Bridge',key:secret()};
  x.baseline=clone(x.config);
  const methods={
    'session.access':(...args)=>({access:!x.denied.has(args.join('.'))}),
    'uci.get':cfg=>{assert.equal(cfg,'wireless');return {values:x.config}},
    'uci.changes':()=>({changes:x.staged}),
    'uci.set':(cfg,id,values)=>{
      assert.equal(cfg,'wireless');
      if(x.reject===id)throw new Error(secret());
      for(const [field,value] of Object.entries(values)){
        (x.staged.wireless??=[]).push(['set',id,field,value]);
        if(x.interrupt===id)throw new Error(secret());
        if(x.partial===id)return 0;
      }
      x.onSet?.(id,values);
      if(x.afterWrite===id)throw new Error(secret());
      return 0;
    },
    'uci.revert':pkg=>{delete x.staged[pkg];return 0},
    'uci.apply':(timeout,checked)=>{
      assert.equal(checked,true);
      assert.equal(timeout,95);
      if(x.rejectApply)throw new Error(secret());
      x.backup={config:clone(x.config),live:clone(x.live),staged:clone(x.staged)};
      for(const [,id,field,value] of x.staged.wireless){
        if(x.skip===id)continue;
        x.config[id][field]=value;
        if(field==='ssid')x.live[radios.find(r=>r.id===id).device].ssid=value;
      }
      x.staged={};
      if(x.uncertain)throw new Error(secret());
      return 0;
    },
    'uci.rollback':()=>{Object.assign(x,x.backup);return 0},
    'uci.confirm':()=>{delete x.backup;return 0},
    'luci-rpc.getWirelessDevices':()=>{if(x.noRuntime)throw new Error(secret());return x.wireless},
    'network.device.status':name=>({present:true,up:!x.down.has(name),carrier:true}),
    'iwinfo.phyname':radio=>({phyname:active.find(r=>r.radio===radio).device.split('-')[0]}),
    // Enumeration is deliberately opposite to configuration and may omit an explicit live binding.
    'iwinfo.devices':()=>({devices:Object.keys(x.live).reverse()}),
    'iwinfo.info':device=>x.live[device],
    'iwinfo.assoclist':()=>({results:[]}),
    'iwinfo.freqlist':()=>({results:[]})
  };
  const rpc={getSessionID:()=>x.sid,declare:spec=>{
    const name=spec.object+'.'+spec.method;
    assert.equal(spec.reject,true);
    assert.ok(Object.hasOwn(methods,name));
    return async (...args)=>{
      x.calls.push(name);
      return clone(methods[name](...args));
    };
  }};
  x.count=name=>x.calls.filter(c=>c===name).length;
  x.api=adapter({extend:o=>o},rpc,{env:{apply_rollback:95},hasSystemFeature:()=>true},{protocol});
  x.targets=active.map(({id,band,bssid},index)=>({profile:id,band,bssid,
    ssid:'Area'+index+'-ABCDEFG@Simplify',password:secret()})).reverse();
  return x;
}

test('exact section and live BSSID select the right AP across three bands, independent of order',async()=>{
  const x=fixture({count:3});
  const s=await x.api.load();
  for(const target of x.targets){
    const ap=s.aps.find(a=>a.id===target.profile);
    assert.equal(ap.bssid,target.bssid);
    assert.equal(ap.radioBand,target.band);
    assert.ok(!JSON.stringify(s).includes(x.config[target.profile].key));
  }
  const review=x.api.reviewGroup(x.targets);
  assert.equal(review.length,3);
  for(const t of x.targets)assert.ok(!JSON.stringify(review).includes(t.password));
  assert.equal(x.count('uci.set'),0);
  const tx=await x.api.applyGroup(x.targets);
  assert.deepEqual(Object.keys(tx).sort(),['deadline','timeout']);
  assert.equal(x.count('uci.apply'),1);
  assert.equal(x.count('uci.confirm'),0);
  assert.equal(x.count('uci.set'),3);
  await assert.rejects(x.api.applyGroup(x.targets),/confirmation/);
  assert.equal(await x.api.confirm(),true);
  assert.equal(x.count('uci.confirm'),1);
  const expected=clone(x.baseline);
  for(const t of x.targets)Object.assign(expected[t.profile],{ssid:t.ssid,key:t.password});
  assert.deepEqual(x.config,expected);
});
test('shared credentials stage once, explicit Undo restores all, same draft can be retried',async()=>{
  const x=fixture();
  const pair={ssid:'Shared-ABCDEFG@simplify',password:secret()};
  const targets=x.targets.map(t=>({...t,...pair}));
  await x.api.load();
  await x.api.applyGroup(targets);
  assert.equal(x.config.ap24.key,pair.password);
  assert.equal(x.config.ap5.key,pair.password);
  await x.api.rollback();
  assert.equal(x.count('uci.rollback'),1);
  assert.deepEqual(x.config,x.baseline);
  assert.deepEqual(x.staged,{});
  await x.api.load();
  await x.api.applyGroup(targets);
  await x.api.confirm();
  assert.equal(x.count('uci.apply'),2);
  assert.equal(x.count('uci.confirm'),1);
});
test('single-band subset preserves every other network and ignores unrelated manual controls',async()=>{
  const x=fixture();
  const only=x.targets.find(t=>t.profile==='ap5');
  await x.api.load();
  await x.api.applyGroup([{...only,hidden:true,channel:'1',enabled:false,security:'none'}]);
  await x.api.confirm();
  assert.equal(x.count('uci.set'),1);
  assert.deepEqual(x.config,{...x.baseline,ap5:{...x.baseline.ap5,ssid:only.ssid,key:only.password}});
});
test('absent 6 GHz, duplicates, wrong profile, band, BSSID, empty credentials and malformed groups fail before writes',async()=>{
  const x=fixture(), [a,b]=x.targets;
  await x.api.load();
  const unsupported={...a,profile:'ap6',band:'6GHz',bssid:radios[2].bssid};
  for(const group of [[],null,[null],[unsupported],[a,a],[a,{...b,band:a.band}],
    [{...a,profile:b.profile}],[{...a,bssid:b.bssid}],[{...a,band:'2.4 GHz'}],
    [{...a,password:''}],[{...a,ssid:undefined}],[{...a,bssid:'FF:FF:FF:FF:FF:FF'}]]){
    assert.throws(()=>x.api.reviewGroup(group));
    await assert.rejects(x.api.applyGroup(group));
  }
  assert.equal(x.count('uci.set'),0);
});
test('unknown live mappings cannot be inferred from SSID, channel, radio or a configured MAC',async()=>{
  for(const mutate of [
    x=>x.noRuntime=true,
    x=>x.wireless.radioA.interfaces[0].section='elsewhere',
    x=>x.wireless.radioA.interfaces.push({section:'ap24',ifname:'phy2-ap1'}),
    x=>x.wireless.radioA.up=false,
    x=>x.live['phy2-ap0'].bssid=undefined,
    x=>x.live['phy2-ap0'].bssid='00:00:00:00:00:00',
    x=>x.live['phy2-ap0'].bssid='01:FF:FF:FF:FF:FF',
    x=>x.live['phy2-ap0'].bssid=radios[1].bssid,
    x=>x.live['phy2-ap0'].frequency=5975,
    x=>x.live['phy2-ap0'].mode='Client',
    x=>x.down.add('phy2-ap0')
  ]){
    const x=fixture();
    x.config.ap24.macaddr=radios[0].bssid;
    mutate(x);
    const data=await x.api.load();
    assert.equal(data.aps.find(a=>a.id==='ap24').bssid,null);
    await assert.rejects(x.api.applyGroup(x.targets),/mapping/);
    assert.equal(x.count('uci.set'),0);
    assert.equal(x.api.review('ap24',{ssid:'Manual'}).length,1);
  }
});
test('changed live BSSID or credential invalidates preflight and a mid-stage remap discards the entire staged diff',async()=>{
  for(const mutate of [
    x=>x.live['phy2-ap0'].bssid='02:00:00:00:00:11',
    x=>x.config.ap24.key=secret(),
    x=>x.denied.add('ubus.uci.rollback'),
    x=>x.denied.add('ubus.uci.revert'),
    x=>x.sid='session-B'
  ]){
    const x=fixture();
    await x.api.load();
    mutate(x);
    await assert.rejects(x.api.applyGroup(x.targets));
    assert.equal(x.count('uci.set'),0);
  }
  const x=fixture();
  await x.api.load();
  x.onSet=()=>{x.live['phy2-ap0'].bssid='02:00:00:00:00:11'};
  await assert.rejects(x.api.applyGroup(x.targets),/mapping/);
  assert.equal(x.count('uci.apply'),0);
  assert.deepEqual(x.staged,{});
  assert.deepEqual(x.config,x.baseline);
});
test('partial second write, lost set acknowledgement or rejected checked apply leaves no group staging behind',async()=>{
  for(const fault of ['reject','interrupt','partial','afterWrite','rejectApply']){
    const x=fixture();
    await x.api.load();
    x[fault]='ap24';
    await assert.rejects(x.api.applyGroup(x.targets),/stage/);
    assert.deepEqual(x.config,x.baseline);
    assert.deepEqual(x.staged,{});
    assert.equal(x.count('uci.confirm'),0);
    delete x[fault];
    await x.api.load();
    await x.api.applyGroup(x.targets);
    await x.api.confirm();
  }
});
test('foreign wireless rows survive concurrent edits and a failed stage never applies unrelated work',async()=>{
  const x=fixture();
  await x.api.load();
  x.onSet=()=>{x.staged.wireless.push(['set','smo_guest','hidden','1'])};
  await assert.rejects(x.api.applyGroup(x.targets),/stage|pending/);
  assert.equal(x.count('uci.revert'),0);
  assert.equal(x.count('uci.apply'),0);
  assert.ok(x.staged.wireless.some(row=>row[1]==='smo_guest'));
  const y=fixture();
  await y.api.load();
  y.onSet=()=>{y.staged.dhcp=[['set','lan','limit','42']]};
  await assert.rejects(y.api.applyGroup(y.targets),/pending/);
  assert.deepEqual(y.staged,{dhcp:[['set','lan','limit','42']]});
  assert.equal(y.count('uci.apply'),0);
});
test('partial apply, wrong passphrase, wrong SSID, BSSID change and unavailable AP all roll back the entire group',async()=>{
  for(const mutate of [
    x=>x.skip='ap24',
    x=>x.after=()=>{x.config.ap5.key=secret()},
    x=>x.after=()=>{x.live['phy2-ap0'].ssid='Stale'},
    x=>x.after=()=>{x.live['phy2-ap0'].bssid='02:00:00:00:00:11'},
    x=>x.after=()=>{x.down.add('phy2-ap0')}
  ]){
    const x=fixture();
    await x.api.load();
    mutate(x);
    await x.api.applyGroup(x.targets);
    x.after?.();
    await assert.rejects(x.api.confirm(),err=>err.rolledBack===true);
    assert.equal(x.count('uci.confirm'),0);
    assert.equal(x.count('uci.rollback'),1);
    assert.deepEqual(x.config,x.baseline);
    assert.deepEqual(x.staged,{});
    delete x.skip;
    x.down.clear();
    await x.api.load();
    await x.api.applyGroup(x.targets);
    await x.api.confirm();
  }
});
test('lost apply acknowledgment cannot confirm, repeat the write or change a different session',async()=>{
  const x=fixture();
  x.uncertain=true;
  await x.api.load();
  await assert.rejects(x.api.applyGroup(x.targets),/acknowledge/);
  await assert.rejects(x.api.confirm(),/verified/);
  await assert.rejects(x.api.applyGroup(x.targets),/confirmation/);
  x.sid='session-B';
  await assert.rejects(x.api.rollback(),/access/);
  assert.equal(x.count('uci.apply'),1);
  assert.equal(x.count('uci.confirm'),0);
  assert.equal(x.count('uci.rollback'),0);
});
test('full inventory check includes a moved or relabelled unselected AP before, during and after staging',async()=>{
  const remap=x=>{
    x.live['phy2-alt']=x.live['phy2-ap0'];
    delete x.live['phy2-ap0'];
    x.wireless.radioA.interfaces[0].ifname='phy2-alt';
  };
  for(const step of ['preflight','staging','confirmation']){
    const x=fixture({count:3});
    await x.api.load();
    const only=[x.targets[0]];
    assert.equal(only[0].profile,'ap6');
    if(step==='preflight')remap(x);
    if(step==='staging')x.onSet=()=>remap(x);
    if(step==='confirmation'){
      await x.api.applyGroup(only);
      remap(x);
      await assert.rejects(x.api.confirm(),err=>err.rolledBack===true);
    }else{
      await assert.rejects(x.api.applyGroup(only),/mapping/);
      assert.equal(x.count('uci.apply'),0);
    }
    assert.deepEqual(x.staged,{});
    assert.deepEqual(x.config,x.baseline);
  }
});
test('linked radios are never silently split or altered by grouped setup',async()=>{
  for(const [section,flag] of [['ap24','smart_connect'],['radioA','smartconnect'],['ap24','band_steering'],
    ['radioA','bandsteering'],['ap24','ssid_sync'],['ap24','smart_connect_group'],['radioA','steering_group']]){
    const x=fixture();
    x.config[section][flag]='managed';
    await x.api.load();
    await assert.rejects(x.api.applyGroup(x.targets),/mapping/);
    assert.equal(x.count('uci.set'),0);
    assert.equal(x.config[section][flag],'managed');
    assert.equal(x.api.review('ap24',{ssid:'Manual'}).length,1);
  }
});
test('local HTTP cannot fetch wireless keys or send any credential to UCI',async()=>{
  const x=fixture({protocol:'http:'});
  await assert.rejects(x.api.load(),/access/);
  await assert.rejects(x.api.applyGroup(x.targets),/access/);
  assert.deepEqual(x.calls,[]);
});
