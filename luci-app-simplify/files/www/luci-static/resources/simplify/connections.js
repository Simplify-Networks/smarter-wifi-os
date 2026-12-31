'use strict';
'require baseclass';
'require rpc';

// Project selected runtime fields only. An access point or an interface named
// "wwan" is not evidence of a mesh or cellular connection.
const declare = (object, method, params=[]) => rpc.declare({object,method,params,reject:true});
const interfaces = declare('network.interface','dump');
const devices = declare('iwinfo','devices');
const info = declare('iwinfo','info',['device']);
const assoc = declare('iwinfo','assoclist',['device']);
const identifier = value => typeof value==='string' && /^[a-zA-Z0-9_.:@-]{1,64}$/.test(value);
const boolean = value => typeof value==='boolean' ? value : null;
const between = (value,min,max) => Number.isFinite(value) && value>=min && value<=max ? value : null;
const cellular = new Set(['3g','qmi','mbim','ncm','modemmanager','directip']);
const isDefault = route => !route?.table && route?.mask===0 && ['0.0.0.0','::'].includes(route.target);

async function links(){
  const dump=await interfaces();
  if(!Array.isArray(dump?.interface)) throw new Error('Missing interface status');
  return dump.interface.filter(row=>identifier(row?.interface)).map(row=>({
    name:row.interface, proto:identifier(row.proto)?row.proto.toLowerCase():null,
    up:boolean(row.up), routed:Array.isArray(row.route)&&row.route.some(isDefault),
    device:[row.l3_device,row.device].find(identifier)||null,
    uptime:between(row.uptime,0,Number.MAX_SAFE_INTEGER)
  }));
}

async function radio(device){
  const data=await info(device);
  if(typeof data?.mode!=='string') throw new Error('Missing radio mode');
  const channel=between(data.channel,1,255);
  if(['Master','AP'].includes(data.mode)) return {ap:true};
  if(!/^mesh( point|point)?$/i.test(data.mode)) return null;
  const result=await assoc(device).catch(()=>null);
  const peers=Array.isArray(result?.results)?result.results:null;
  const signals=(peers||[]).map(p=>between(p?.signal,-127,-1)).filter(n=>n!==null);
  return {device,channel,frequency:between(data.frequency,1,71000),
    peers:peers?.length??null,signal:signals.length?Math.max(...signals):null};
}

return baseclass.extend({
  async mobile(){
    // Do not request modem credentials, PINs, subscriber IDs, or a wireless key.
    // netifd does not expose a standard cellular signal or SIM status reading.
    return (await links()).filter(row=>cellular.has(row.proto));
  },
  async mesh(){
    const wifi=await devices();
    if(!Array.isArray(wifi?.devices)) throw new Error('Missing wireless status');
    const names=[...new Set(wifi.devices.filter(identifier))];
    const results=await Promise.allSettled(names.map(radio));
    const rows=results.filter(r=>r.status==='fulfilled'&&r.value).map(r=>r.value);
    return {aps:rows.filter(r=>r.ap).length,mesh:rows.filter(r=>!r.ap),
      partial:results.some(r=>r.status==='rejected')||rows.some(r=>!r.ap&&r.peers===null)};
  }
});
