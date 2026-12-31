'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const source=name=>fs.readFileSync(require('node:path').join(__dirname,'../files/www/luci-static/resources/simplify/'+name+'.js'),'utf8');
const base={extend:x=>x};
const planner=new Function('baseclass',source('guestplan'))(base);
const {parse,plan}=planner;
const key=crypto.randomBytes(18).toString('hex'),draft={ssid:'Simplify Guest',key,enabled:false};
const fixture=()=>({
  wireless:{radio0:{'.type':'wifi-device',type:'mac80211',band:'2g'},home:{'.type':'wifi-iface',device:'radio0',mode:'ap',network:'lan',ssid:'Home',key:'sensitive'}},
  network:{lan:{'.type':'interface',ipaddr:'192.168.1.1/24'},wan:{'.type':'interface',proto:'dhcp'}},
  dhcp:{dns:{'.type':'dnsmasq'}},
  firewall:{defaults:{'.type':'defaults',input:'REJECT',forward:'REJECT'},lan:{'.type':'zone',name:'lan',network:'lan'},wan:{'.type':'zone',name:'wan',network:['wan','wan6']}}
});
function setup(){
  const v=fixture();
  for(const w of plan(parse(v,[]),draft).writes)v[w.config][w.id]={'.type':w.type,'.name':w.id,...w.values};
  return v;
}
test('Guest setup enforces a separate disabled WPA2 BSS, DHCP, isolation and WAN-only forwarding',()=>{
  const v=setup(),m=parse(v,[]);
  assert.ok(m.supported&&m.exists&&!m.enabled);
  assert.equal(v.network.smo_guest.device,'br-smo-guest');
  assert.equal(v.dhcp.smo_guest.interface,'smo_guest');
  assert.equal(v.wireless.smo_guest.encryption,'psk2');
  assert.equal(v.wireless.smo_guest.isolate,'1');
  assert.equal(v.firewall.smo_guest.input,'REJECT');
  assert.equal(v.firewall.smo_guest.forward,'REJECT');
  assert.equal(v.firewall.smo_guest_wan.dest,'wan');
  assert.equal(v.firewall.smo_guest_dns.dest_port,'53');
  assert.equal(v.firewall.smo_guest_dhcp.dest_port,'67');
  assert.equal(JSON.stringify(m).includes(key),false);
  assert.equal(JSON.stringify(m).includes('sensitive'),false);
  assert.equal(JSON.stringify(plan(m,{...draft,enabled:true}).rows).includes(key),false);
  assert.deepEqual(plan(m,{...draft,enabled:true,key:''}).writes,[{config:'wireless',id:'smo_guest',op:'set',values:{disabled:'0'}}]);
});
test('First transaction cannot enable an AP or use unsafe credentials or names',()=>{
  const m=parse(fixture(),[]);
  for(const change of [{enabled:true},{key:'short'},{key:''},{key:'a'.repeat(64)},{key:'a'.repeat(12)+'\n'},{ssid:' Home '},{ssid:'Home'},{ssid:'a\nname'},{ssid:'✦'.repeat(11)}])
    assert.throws(()=>plan(m,{...draft,...change}));
});
test('Reject managed section drift, conflicting access or bypasses',()=>{
  for(const mutate of [
    v=>delete v.dhcp.smo_guest,
    v=>v.network.smo_guest_br.ports='eth0',
    v=>v.firewall.smo_guest_wan.dest='lan',
    v=>v.firewall.smo_guest.input='ACCEPT',
    v=>v.wireless.smo_guest.isolate='0',
    v=>v.wireless.smo_guest.network='lan',
    v=>v.wireless.smo_guest.encryption='none',
    v=>v.wireless.radio0.disabled='1',
    v=>v.firewall.extra={'.type':'rule',src:'*',target:'ACCEPT'},
    v=>v.firewall.lan.network=['lan','smo_guest'],
    v=>v.network.lan.ipaddr='192.168.1.1/16'
  ]){
    const v=setup();mutate(v);assert.equal(parse(v,[]).supported,false);
  }
});
test('Reject overlapping live networks and reserved sections before setup',()=>{
  const v=fixture();
  assert.equal(parse(v,[{interface:'test','ipv4-address':[{address:'192.168.77.20',mask:24}]}]).supported,false);
  v.network.smo_guest={'.type':'interface'};
  assert.equal(parse(v,[]).supported,false);
});
function mock(){
  const v=fixture(),x={rows:{},applied:false};
  const api={
    'session.access':()=>({access:true}),'uci.get':pkg=>({values:v[pkg]}),'uci.changes':()=>({changes:x.rows}),
    'network.interface.dump':()=>({interface:[]}),
    'file.exec':()=>({code:0,stdout:'active'}),
    'uci.add':(pkg,type,id,fields)=>{
      const ops=x.rows[pkg]??=[];
      ops.push(['set',id,type],...Object.entries(fields).map(([k,value])=>['set',id,k,value]));
      if(x.interfere)x.rows.system=[['set','foo','bar','1']];
      return {section:id};
    },
    'uci.apply':(duration,checked)=>{assert.ok(duration>=90&&checked);x.applied=true;return 0},
    'uci.rollback':()=>0,'uci.revert':pkg=>{delete x.rows[pkg];return 0}
  };
  const rpc={getSessionID:()=>x.sid||'session',declare:spec=>async(...args)=>structuredClone(api[spec.object+'.'+spec.method](...args))};
  x.tx=new Function('baseclass','rpc','planner','L','globalThis',source('guesttx'))(base,rpc,planner,{env:{}},{crypto:crypto.webcrypto});
  return x;
}
test('Four-package guest setup validates the staged changes and reverts the exact draft',async()=>{
  const x=mock(),r=await x.tx.read();
  const result=await x.tx.apply(draft,plan(r.model,draft).rows);
  assert.ok(result.canRollback&&x.applied);assert.equal(Object.keys(x.rows).length,4);
  await x.tx.rollback();assert.deepEqual(x.rows,{});
});
test('Reject stale sessions and preserve unrelated edits during staging',async()=>{
  for(const kind of ['other','session','interfere']){
    const x=mock(),r=await x.tx.read();
    if(kind==='other')x.rows.system=[['set','foo','bar','1']];
    if(kind==='session')x.sid='new';
    if(kind==='interfere')x.interfere=true;
    await assert.rejects(x.tx.apply(draft,plan(r.model,draft).rows));
    assert.equal(x.applied,false);
    if(kind!=='session')assert.ok(x.rows.system);
  }
});
test('Runtime verification requires both live zone hooks and the actual fw4 directional reject chains',async()=>{
  const v=setup(),texts={
    input:'iifname "br-smo-guest" jump input_smo_guest',
    forward:'iifname "br-smo-guest" jump forward_smo_guest',
    input_smo_guest:'Guest DHCP\nGuest DNS\njump reject_from_smo_guest',
    forward_smo_guest:'meta nfproto ipv4 jump accept_to_wan\njump reject_to_smo_guest'
  };
  const api={
    'session.access':()=>({access:true}),'uci.get':pkg=>({values:v[pkg]}),'uci.changes':()=>({changes:{}}),
    'network.interface.dump':()=>({interface:[{interface:'smo_guest',up:true,device:'br-smo-guest','ipv4-address':[{address:'192.168.77.1',mask:24}]}]}),
    'network.device.status':()=>({type:'bridge',up:true,'bridge-members':[]}),
    'file.exec':(cmd,args)=>({code:0,stdout:cmd==='/usr/sbin/nft'?texts[args.at(-1)]:'active'})
  };
  const rpc={getSessionID:()=>'session',declare:spec=>async(...args)=>structuredClone(api[spec.object+'.'+spec.method](...args))};
  const tx=new Function('baseclass','rpc','planner','L','globalThis',source('guesttx'))(base,rpc,planner,{env:{}},{crypto:crypto.webcrypto});
  assert.equal((await tx.read()).writable,true);
  for(const chain of Object.keys(texts)){
    const value=texts[chain];
    texts[chain]='';
    assert.equal((await tx.read()).writable,false);
    texts[chain]=value;
  }
  texts.forward_smo_guest+='\njump accept_to_lan';
  assert.equal((await tx.read()).writable,false);
});
