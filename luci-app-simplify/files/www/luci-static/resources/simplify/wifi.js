'use strict';
'require baseclass';
'require rpc';

// Use LuCI's authenticated transport. Never place secrets in LuCI's shared UCI
// cache or return raw configuration, pending changes or backend exceptions.
const declare = (object, method, params) => rpc.declare({object, method, params, reject:true, nobatch:true});
const access = declare('session', 'access', ['scope','object','function']);
const get = declare('uci','get',['config']);
const changes = declare('uci','changes',[]);
const set = declare('uci','set',['config','section','values']);
const revert = declare('uci','revert',['config']);
const applyChecked = declare('uci','apply',['timeout','rollback']);
const confirm = declare('uci','confirm',[]);
const rollback = declare('uci','rollback',[]);
const freq = declare('iwinfo','freqlist',['device']);
const devices = declare('iwinfo','devices',[]);
const info = declare('iwinfo','info',['device']);
const linkStatus = declare('network.device','status',['name']);
const wirelessStatus = declare('luci-rpc','getWirelessDevices',[]);
const assoc = declare('iwinfo','assoclist',['device']);
const phyname = declare('iwinfo','phyname',['section']);
const list = v => Array.isArray(v) ? v : [];
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const optional = p => p.catch(() => null);
const allowed = async (...args) => (await optional(access(...args)))?.access === true;
const on = v => ['1','yes','true','on','enabled'].includes(v);
const validId = v => typeof v === 'string' && /^[a-zA-Z0-9_]+$/.test(v);
const ok = v => v === 0 || (object(v) && !Object.keys(v).length);
const messages = {
  denied:'Your session needs LuCI wireless configuration access. Sign in with an authorised account.',
  pending:'Resolve pending changes in LuCI before editing Wi-Fi.',
  applied:'A Wi-Fi change is waiting for confirmation. Reconnect and confirm it or wait for automatic rollback.',
  changed:'The Wi-Fi settings changed. Refresh and review them again.',
  mapping:'A selected Wi-Fi radio is unavailable or its BSSID changed. Restore its original mapping and resume the saved registration.',
  group:'The registered networks could not be verified. Resume the protected draft to try again.',
  unsupported:'Manage this configuration in LuCI Wireless to preserve its advanced settings.',
  read:'Unable to read Wi-Fi configuration. Check your connection and permissions.',
  stage:'Could not safely stage the Wi-Fi changes. Inspect pending changes in LuCI before retrying.',
  expired:'The confirmation window has closed. Refresh the router status before making more changes.'
};
class WifiError extends Error {}
function fail(message){throw new WifiError(message);}
const feature = key => typeof L !== 'undefined' && !!L.hasSystemFeature?.('hostapd', key);
const securityNames = {'psk2':'WPA2 Personal','sae-mixed':'WPA2/WPA3 Personal','sae':'WPA3 Personal','none':'Open'};
const channelBand = {'2g':2,'5g':5,'6g':6};
const bandLabel = {'2g':'2.4 GHz','5g':'5 GHz','6g':'6 GHz'};
const radioBands = {'2g':'2.4GHz','5g':'5GHz','6g':'6GHz'};
function canonicalBssid(value){
  if(typeof value!=='string'||!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(value)||
    value==='00:00:00:00:00:00'||(parseInt(value.slice(0,2),16)&1))return null;
  return value.toUpperCase();
}
function frequencyMatches(band,mhz){
  if(!Number.isFinite(mhz))return false;
  return band==='2.4GHz'?mhz>=2400&&mhz<=2500:band==='5GHz'?mhz>=4900&&mhz<5925:
    band==='6GHz'&&mhz>=5925&&mhz<=7125;
}
// Vendor-specific synchronisation can propagate a nominal single-AP write.
// Do not disable it or silently split a managed group.
function linked(section){
  return ['smart_connect','smartconnect','band_steering','bandsteering','ssid_sync',
    'smart_connect_group','steering_group'].some(key=>section[key]!=null&&
      !['','0','no','false','off','disabled'].includes(String(section[key]).toLowerCase()));
}
let snapshot = null, transaction = null, busy = false;
function session(){
  const sid = rpc.getSessionID();
  if (!sid || /^0+$/.test(sid)) fail(messages.denied);
  return sid;
}
function sameSession(sid){ if (sid !== session()) fail(messages.denied); }
function active(){
  if(transaction && Date.now() >= transaction.deadline) transaction = null;
  return transaction;
}
async function permits(){
  const read = await Promise.all([allowed('uci','wireless','read'),allowed('ubus','uci','get')]);
  if (!read.every(Boolean)) fail(messages.denied);
  const permitted = await Promise.all([allowed('uci','wireless','write'),
    ...['changes','set','apply','confirm'].map(name => allowed('ubus','uci',name))]);
  return permitted.every(Boolean);
}
// Inspect every config. UCI apply applies all pending packages for this session.
async function pending(wirelessOnly=false){
  const reply = await changes();
  if(!object(reply?.changes)) fail(messages.pending);
  const entries=[];
  for(const [pkg, rows] of Object.entries(reply.changes)){
    if(wirelessOnly&&pkg!=='wireless')continue;
    if(!Array.isArray(rows)) fail(messages.pending);
    for (const row of rows){
      if(pkg!=='wireless'||!Array.isArray(row)||row.length!==4||row[0]!=='set')
        return null;
      entries.push([row[1],row[2],row[3]]);
    }
  }
  return entries;
}
// A native rollback can put the attempted changes back in this session.
// Compare only within the current page lifetime. Never retain the passphrase.
async function fingerprint(rows){
  if (!rows?.length || !globalThis.crypto?.subtle) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(rows));
  try {
    const sum = await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(sum)).join(',');
  }finally{ bytes.fill(0); }
}
async function discardRestored(tx){
  try{
    sameSession(tx.sid);
    if(!tx.mark || tx.uncertain || !await allowed('ubus','uci','revert')) return;
    const rows=await pending(!!tx.group);
    if(await fingerprint(rows) !== tx.mark || JSON.stringify(await pending(!!tx.group))!==JSON.stringify(rows)) return;
    sameSession(tx.sid);
    await revert('wireless');
  }catch { /* A subsequent read reports remaining pending edits. */ }
}
function matches(rows, writes){
  const count=writes.reduce((n,w)=>n+Object.keys(w.values).length,0);
  return !!rows && count===rows.length && writes.every(w =>
    Object.entries(w.values).every(([option,value]) => rows.some(r =>
      r[0]===w.id && r[1]===option && r[2]===value)));
}
async function runtime(writable){
  const [names,radios]=await Promise.all([optional(devices()),writable?optional(wirelessStatus()):null]);
  // The status reply may contain keys. Retain only section -> live interface bindings.
  const bindings=[];
  for(const [radio,r] of Object.entries(radios||{})){
    if(!validId(radio)||r?.up!==true||r.pending||r.disabled)continue;
    for(const i of list(r.interfaces))if(validId(i?.section)&&typeof i.ifname==='string'&&/^[a-zA-Z0-9_.-]{1,15}$/.test(i.ifname))
      bindings.push({radio,id:i.section,device:i.ifname});
  }
  const interfaces=new Set([...list(names?.devices),...bindings.map(b=>b.device)]);
  const live=await Promise.all([...interfaces].map(async device=>{
    const data=await optional(info(device));
    if(!data || data.mode!=='Master') return null;
    // iwinfo can retain an AP after hostapd stops. Check its live link independently.
    const link=await optional(linkStatus(device));
    const up=link?.present===false||link?.up===false||link?.carrier===false?false:
      link?.up===true?true:null;
    const clients=up===false?null:await optional(assoc(device));
    return {device,phy:data.phy,ssid:data.ssid,up,bssid:canonicalBssid(data.bssid),frequency:data.frequency,
      activeChannel:up===true?data.channel??null:null,
      clientCount:Array.isArray(clients?.results)?clients.results.length:null};
  })).then(rows=>rows.filter(Boolean));
  return {bindings,live};
}
function mappedAp({bindings,live},ap){
  // Never identify the target from an SSID, interface order, LAN MAC or radio MAC.
  const links=bindings.filter(b=>b.id===ap.id);
  if(links.length!==1||links[0].radio!==ap.radio||
    bindings.filter(b=>b.device===links[0].device).length!==1)return null;
  const row=live.find(x=>x.device===links[0].device);
  if(!row?.bssid||!row.up||row.ssid!==ap.ssid||!frequencyMatches(ap.radioBand,row.frequency)||
    live.filter(x=>x.bssid===row.bssid).length!==1)return null;
  return row;
}
async function radioData(id,band){
  const [f,p]=await Promise.all([optional(freq(id)),optional(phyname(id))]);
  const supported=list(f?.results).filter(c => c && c.band===channelBand[band] &&
    Number.isInteger(c.channel) && c.channel>0 && !c.restricted && !c.no_ir &&
    !c.disabled && !c.no_outdoor && !list(c.flags).some(s=>['disabled','no_ir','no_outdoor'].includes(s)));
  const choices=[...new Set(supported.map(c=>String(c.channel)))];
  if(feature('acs') && channelBand[band]) choices.unshift('auto');
  return {choices,phy:p?.phyname};
}
async function read(verifying=false){
  if(typeof location!=='undefined'&&location.protocol!=='https:')fail(messages.denied);
  const sid=session();
  const canWrite=await permits();
  const staged=await pending();
  const hasPending=staged?.length !== 0;
  let values;
  try {values=(await get('wireless'))?.values;}
  catch(e){
    // A wired-only OpenWrt image may omit /etc/config/wireless entirely.
    if(!/ubus code 4:/.test(e?.message||'')) throw e;
    values={};
  }
  if (!object(values)) fail(messages.read);
  const ifaces=Object.entries(values).filter(([id,v])=>v?.['.type']==='wifi-iface');
  const radios=new Map(), observed=await runtime(canWrite), marks=new Map();
  const aps=await Promise.all(ifaces.filter(([id,v])=>id!=='smo_guest'&&v.mode==='ap').map(async ([id,v])=>{
    const radio=v.device;
    const r=validId(radio)&&Object.hasOwn(values,radio)?values[radio]:null;
    if(!r||r['.type']!=='wifi-device'||!validId(id)) return null;
    const band=r.band||({'11a':'5g','11g':'2g'})[r.hwmode]||'';
    if(!radios.has(radio)) radios.set(radio,radioData(radio,band));
    const {choices,phy}=await radios.get(radio);
    const peers=ifaces.filter(([other,x])=>other!==id && x.device===radio);
    const radioDisabled=on(r.disabled);
    const enabled=!on(v.disabled)&&!radioDisabled;
    const ssid=typeof v.ssid==='string'?v.ssid:'';
    const security=typeof v.encryption==='string'?v.encryption:'none';
    const auth=band==='6g'?[]:['psk2'];
    if(feature('sae')) auth.push(...(band==='6g'?['sae']:['sae-mixed','sae']));
    const hasKey=typeof v.key==='string'&&v.key.length>0;
    const radioBand=radioBands[r.band]||null;
    const bound=enabled?mappedAp(observed,{id,radio,radioBand,ssid}):null;
    // Keep legacy telemetry available for manual edits without a verified binding.
    const same=observed.live.filter(x=>phy&&x.phy===phy&&x.ssid===ssid);
    const found=bound||(enabled&&same.length===1?same[0]:null);
    if(bound)marks.set(id,await fingerprint([id,ssid,v.key]));
    const channel=String(r.channel||'auto');
    const unsupported=!channelBand[band] || !Object.hasOwn(securityNames,security)
      || (r.type!=null&&r.type!=='mac80211') || (v.encryption!=null&&typeof v.encryption!=='string')
      || (band==='6g' && security!=='sae') || v.sae_password!=null || v.wpa_psk_file!=null
      || v.wpa_psk!=null || v.ppsk!=null || v.mld!=null || v.wds==='1' || v.ft_over_ds==='1'
      || v.ieee80211r==='1' || v.owe_transition_ifname!=null;
    const canEnableRadio=peers.every(([,x])=>on(x.disabled));
    const reason=unsupported?messages.unsupported:radioDisabled&&!canEnableRadio?
      'Enabling this radio would also start another interface. Use LuCI Wireless.':'';
    return {id,radio,band:bandLabel[band]||'Unknown',radioBand,bssid:bound?.bssid??null,
      linked:linked(v)||linked(r),
      ssid,security,securityOptions:[...new Set([security,...auth])],
      pmf:['0','1','2'].includes(v.ieee80211w)?v.ieee80211w:null,
      hidden:on(v.hidden),ifaceDisabled:on(v.disabled),enabled,radioDisabled,canEnableRadio,hasKey,channel,
      channels:peers.some(([,x])=>x.mode!=='ap'&&!on(x.disabled))?[channel]:[...new Set([channel,...choices])],
      peers:peers.length,editable:!reason,reason,
      device:found?.device??null,up:enabled?(found?.up??null):false,
      activeChannel:found?.activeChannel??null,clientCount:found?.clientCount??null};
  }));
  sameSession(sid);
  const reason=!verifying&&active()?messages.applied:hasPending?messages.pending:canWrite?'':messages.denied;
  return {sid,marks,data:{aps:aps.filter(Boolean),writable:!reason,pending:hasPending,reason}};
}
function target(s,id){
  if(!s) fail(messages.changed);
  sameSession(s.sid);
  if(!s.data.writable) fail(s.data.reason);
  const ap=s.data.aps.find(x=>x.id===id);
  if(!ap) fail(messages.changed);
  if(!ap.editable) fail(ap.reason);
  return ap;
}
function plan(ap,draft){
  if(!object(draft)) fail('Review the Wi-Fi settings first.');
  const {ssid=ap.ssid,hidden=ap.hidden,enabled=ap.enabled,security=ap.security,
    channel=ap.channel,password=''}=draft;
  if(typeof ssid!=='string'||!ssid.trim()||/[\x00-\x1f\x7f]/.test(ssid)
    ||new TextEncoder().encode(ssid).length>32) fail('Enter a network name of 1–32 UTF-8 bytes without control characters.');
  if(typeof hidden!=='boolean'||typeof enabled!=='boolean') fail('Check the Wi-Fi switch settings.');
  if(!ap.channels.includes(channel)) fail('Select a supported channel.');
  if(!ap.securityOptions.includes(security)) fail('Choose a supported security mode.');
  if(typeof password!=='string'||(password&&!/^[\x20-\x7e]{8,63}$/.test(password)))
    fail('Enter a passphrase of 8–63 printable ASCII characters.');
  if(security==='none'&&(password||enabled&&!ap.enabled)) fail('Choose WPA security and set a password before enabling this network.');
  if(security!=='none'&&!password&&(security!==ap.security||(!ap.hasKey&&enabled))) fail('Enter a new password for this security mode.');
  const rows=[], network={},radio={};
  function row(field,label,before,after){rows.push({field,label,before,after});}
  if(ssid!==ap.ssid){network.ssid=ssid;row('ssid','Network name',ap.ssid,ssid);}
  if(hidden!==ap.hidden){network.hidden=hidden?'1':'0';row('hidden','Hidden network',ap.hidden?'Yes':'No',hidden?'Yes':'No');}
  if(enabled!==ap.enabled){
    if(ap.radioDisabled){
      if(!ap.canEnableRadio) fail(messages.unsupported);
      radio.disabled='0';
      row('radio','Radio '+ap.radio,'Off','On');
    }
    if(!enabled||!ap.radioDisabled||ap.ifaceDisabled) network.disabled=enabled?'0':'1';
    row('enabled','Wi-Fi network',ap.enabled?'On':'Off',enabled?'On':'Off');
  }
  if(security!==ap.security){
    network.encryption=security;
    // Retain an existing stronger management-frame policy. Avoid staging no-ops.
    const minPmf=security==='sae'?2:security==='sae-mixed'?1:0;
    if(minPmf>Number(ap.pmf)) network.ieee80211w=String(minPmf);
    row('security','Security',securityNames[ap.security],securityNames[security]);
  }
  if(password){network.key=password;row('password','Password',ap.hasKey?'Set':'None','Replace');}
  if(channel!==ap.channel){radio.channel=channel;row('channel','Channel on '+ap.radio,ap.channel,channel);}
  if(!rows.length) fail('There are no changes to apply.');
  return {rows,writes:[{id:ap.id,values:network},{id:ap.radio,values:radio}].filter(w=>Object.keys(w.values).length)};
}
// Keep only a redacted preflight snapshot. The new key lives exclusively in the
// immediate function call and the necessary authenticated RPC request.
function sameConfig(a,b) {
  return ['ssid','radio','security','hidden','enabled','pmf','radioDisabled','hasKey','channel','band','peers','ifaceDisabled']
    .every(k=>a[k]===b[k]);
}
function inventory(s){
  return s.data.aps.filter(a=>a.enabled&&a.editable&&!a.linked&&a.security!=='none'&&a.bssid)
    .map(({id,radio,radioBand,device,bssid,ssid})=>({id,radio,radioBand,device,bssid,ssid}))
    .sort((a,b)=>a.id<b.id?-1:a.id===b.id?0:1);
}
function sameInventory(before,after){
  return before.length===after.length&&before.every((ap,index)=>
    ['id','radio','radioBand','device','bssid'].every(key=>ap[key]===after[index][key]));
}
function groupPlan(s,targets){
  if(!s)fail(messages.changed);
  sameSession(s.sid);
  if(!s.data.writable)fail(s.data.reason);
  if(!Array.isArray(targets)||targets.length<1||targets.length>3)fail(messages.group);
  const bands=new Set(),bssids=new Set();
  return targets.map(item=>{
    if(!object(item))fail(messages.group);
    const {profile,band,ssid,password}=item,bssid=canonicalBssid(item.bssid);
    if(!bssid||bssid!==item.bssid||bssids.has(bssid)||bands.has(band))fail(messages.mapping);
    bssids.add(bssid);bands.add(band);
    const matches=s.data.aps.filter(a=>a.radioBand===band&&a.bssid===bssid);
    if(matches.length!==1||matches[0].id!==profile)fail(messages.mapping);
    const ap=target(s,profile);
    if(!ap.enabled||!ap.up||ap.linked||ap.security==='none'||!s.marks.get(profile))fail(messages.mapping);
    if(typeof ssid!=='string'||typeof password!=='string'||!password)fail(messages.group);
    // Only these two options may be staged. Ignore any unrelated controls in manual drafts.
    const {rows,writes}=plan(ap,{ssid,password});
    return {ap,rows,writes,ssid,password};
  });
}
async function stageGroup(targets){
  if(active())fail(messages.applied);
  if(typeof location!=='undefined'&&location.protocol!=='https:')fail(messages.denied);
  const original=snapshot;
  if(!Array.isArray(targets))fail(messages.group);
  const copies=targets.map(t=>({...t}));
  const before=groupPlan(original,copies);
  const sid=original.sid;
  if(!await allowed('ubus','uci','rollback')||!await allowed('ubus','uci','revert'))fail(messages.denied);
  const latest=await read();
  sameSession(sid);
  const fresh=groupPlan(latest,copies);
  const offered=inventory(original);
  if(!sameInventory(offered,inventory(latest)))fail(messages.mapping);
  const proofs=await Promise.all(fresh.map(async ({ap,ssid,password})=>{
    const prior=before.find(x=>x.ap.id===ap.id)?.ap;
    if(!prior||!sameConfig(prior,ap)||original.marks.get(ap.id)!==latest.marks.get(ap.id))fail(messages.changed);
    const mark=await fingerprint([ap.id,ssid,password]);
    if(!mark)fail(messages.group);
    return {ap,mark};
  }));
  return commit(sid,fresh.flatMap(x=>x.writes),{proofs,offered:inventory(latest)});
}
// A failed set can still have staged some options. Revert only our exact
// acknowledged rows plus a subset of the last attempted section.
async function cleanupGroup(sid,written,attempt){
  try{
    sameSession(sid);
    if(!await allowed('ubus','uci','revert'))return;
    const rows=await pending(true);
    if(!rows?.length)return;
    const prior=rows.filter(([id])=>id!==attempt?.id);
    if(!matches(prior,written))return;
    if(attempt){
      const options=new Set();
      for(const [id,key,value] of rows){
        if(id!==attempt.id)continue;
        if(options.has(key)||!Object.hasOwn(attempt.values,key)||attempt.values[key]!==value)return;
        options.add(key);
      }
    }
    if(JSON.stringify(await pending(true))!==JSON.stringify(rows))return;
    sameSession(sid);
    await revert('wireless');
  }catch{ /* Unverified or foreign edits must remain available in LuCI. */ }
}
async function cleanup(sid,writes){
  try{
    sameSession(sid);
    if(!writes.length||!await allowed('ubus','uci','revert')) return false;
    if(!matches(await pending(),writes)) return false;
    sameSession(sid);
    return ok(await revert('wireless'));
  }catch{return false;}
}
async function stage(id,draft){
  if(active()) fail(messages.applied);
  draft={...draft};
  const current=target(snapshot,id);
  const wanted=plan(current,draft);
  const sid=snapshot.sid;
  const latest=await read();
  sameSession(sid);
  const ap=target(latest,id);
  if(!sameConfig(current,ap)) fail(messages.changed);
  const fresh=plan(ap,draft);
  if(JSON.stringify(fresh.rows)!==JSON.stringify(wanted.rows)) fail(messages.changed);
  return commit(sid,fresh.writes,null);
}
async function commit(sid,writes,group){
  const written=[];
  let mark=null,attempt=null;
  try{
    for(const change of writes){
      const prior=await pending();
      if(!matches(prior,written)) fail(messages.pending);
      sameSession(sid);
      attempt=change;
      if(!ok(await set('wireless',change.id,change.values))) fail(messages.stage);
      // Some RPC backends acknowledge a section even if only one option was staged.
      // Treat it as an attempted write until the exact new rows are observable.
      if(group&&!matches(await pending(true),[...written,change]))fail(messages.stage);
      written.push(change);
      attempt=null;
    }
    if(group){
      // rpcd has staged the new credentials. The AP must still be live under
      // its original identity until the one checked apply below.
      const observed=await runtime(true);
      for(const ap of group.offered){
        const current=mappedAp(observed,ap);
        if(current?.bssid!==ap.bssid||current.device!==ap.device)fail(messages.mapping);
      }
    }
    // Re-read the entire staged diff and refuse to apply another tab's changes.
    const rows=await pending();
    if(!matches(rows,written)) fail(messages.stage);
    mark=await fingerprint(rows);
    if(group&&(!mark||!matches(await pending(),written)))fail(messages.stage);
    sameSession(sid);
  }catch(error){
    snapshot=null;
    if(group)await cleanupGroup(sid,written,attempt);
    else if(written.length)await cleanup(sid,written);
    if(error instanceof WifiError) throw error;
    fail(messages.stage);
  }
  const timeout=Math.max(90,Math.min(300,Math.floor(Number(L.env?.apply_rollback)||90)));
  const deadline=Date.now()+timeout*1000;
  snapshot=null;
  transaction={sid,deadline,timeout,mark,group};
  try{
    // rpcd maintains its own deadline even if the browser goes away.
    // Use the native checked RPC, never commit or apply_unchecked.
    if(!ok(await applyChecked(timeout,true))) fail(messages.stage);
    return {deadline,timeout};
  }catch{
    // A transport failure can mean the router already restarted Wi-Fi.
    // Do not auto-confirm, blindly repeat the write or assume success.
    transaction.uncertain=true;
    if(group){
      // A definite pre-apply rejection may leave the entire session diff.
      // A lost reply with an empty diff is left to rpcd's checked deadline.
      if(await cleanup(sid,written)){
        transaction=null;
        fail(messages.stage);
      }
    }
    fail('The router did not acknowledge the apply request. Allow '+timeout+' seconds for automatic rollback, then check pending changes in LuCI.');
  }
}
async function verifyGroup(tx){
  // Re-read credentials and active SSIDs, including the live section bindings.
  // Retain only the in-memory fingerprints while the user is reconnecting.
  const latest=await read(true);
  sameSession(tx.sid);
  if(!sameInventory(tx.group.offered,inventory(latest)))fail(messages.mapping);
  for(const {ap,mark} of tx.group.proofs){
    const now=target(latest,ap.id);
    if(now.bssid!==ap.bssid||now.radioBand!==ap.radioBand||!now.up||!now.enabled||
      !sameConfig({...ap,ssid:now.ssid,hasKey:true},now)||latest.marks.get(now.id)!==mark)fail(messages.group);
  }
}
async function finish(keep){
  if(busy) fail('Wait for the current operation to finish.');
  const tx=active();
  if(!tx) fail(messages.expired);
  sameSession(tx.sid);
  if(tx.uncertain&&keep) fail('This change could not be verified. Wait for automatic rollback.');
  busy=true;
  try{
    let failedVerification=false;
    if(keep&&tx.group){
      try{await verifyGroup(tx);}
      catch{
        // A partial group must never be confirmed. Keep the daemon draft for retry.
        sameSession(tx.sid);
        keep=false;
        failedVerification=true;
      }
    }
    if(!keep&&!await allowed('ubus','uci','rollback'))
      fail('This session cannot roll back early. Leave the changes unconfirmed until the timer expires.');
    if(!active()) fail(messages.expired);
    sameSession(tx.sid);
    if(!ok(await (keep?confirm():rollback()))) fail('The router did not acknowledge your request. Check the connection and try again.');
    if(!keep) await discardRestored(tx);
    transaction=null;
    snapshot=null;
    if(failedVerification){
      const e=new WifiError('OpenWrt could not verify every selected radio. All changes were undone. Resume the saved registration to try again.');
      e.rolledBack=true;
      throw e;
    }
    return true;
  }catch(e){
    if(e instanceof WifiError) throw e;
    fail('The router did not confirm your request. Reconnect and check the network before the timer expires.');
  }finally{busy=false;}
}
return baseclass.extend({
  async load(){
    if(busy) fail('Wait for the current operation to finish.');
    snapshot=null;
    try{
      if(transaction && Date.now()>=transaction.deadline) {
        const expired=transaction;
        transaction=null;
        await discardRestored(expired);
      }
      const next=await read();
      snapshot=next;
      return JSON.parse(JSON.stringify(next.data));
    }catch(e){
      if(e instanceof WifiError) throw e;
      fail(messages.read);
    }
  },
  review(id,draft){
    if(active()) fail(messages.applied);
    return plan(target(snapshot,id),draft).rows;
  },
  reviewGroup(targets){
    if(active())fail(messages.applied);
    return groupPlan(snapshot,targets).map(({ap,rows})=>({profile:ap.id,band:ap.radioBand,rows}));
  },
  async applyGroup(targets){
    if(busy)fail('Wait for the current operation to finish.');
    busy=true;
    try{return await stageGroup(targets);}
    catch(e){
      if(e instanceof WifiError)throw e;
      fail(messages.read);
    }finally{busy=false;}
  },
  async apply(id,draft){
    if(busy) fail('Wait for the current operation to finish.');
    busy=true;
    try{return await stage(id,draft);}
    catch(e){
      if(e instanceof WifiError) throw e;
      fail(messages.read);
    }finally{busy=false;}
  },
  confirm(){return finish(true);},
  rollback(){return finish(false);}
});
