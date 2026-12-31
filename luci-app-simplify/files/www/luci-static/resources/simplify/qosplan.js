'use strict';
'require baseclass';

// SQM 1.7 stores integral kbit/s. Use decimal Mbps at the UI boundary only.
const messages={
  missing:'Install sqm-scripts and the matching CAKE kernel module to manage WAN queues.',
  stopped:'Enable the SQM service in LuCI Startup, then refresh this page.',
  offline:'Connect the WAN before editing its queues.',
  offload:'Hardware flow offloading can bypass SQM. Disable hardware flow offloading in LuCI Firewall before enabling traffic shaping.',
  conflict:'Another traffic controller is already attached to this WAN. Review it before using SQM.',
  unsupported:'This WAN device cannot safely use the standard SQM download queue.',
  partial:'The router could not verify both CAKE queues and the download redirect. Check the SQM service and refresh.',
  unavailable:'Queue status is unavailable. Check the router connection and your LuCI permissions.'
};
const validDevice=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,10}$/.test(v)&&!['lo','br-lan'].includes(v);
const validKbit=v=>typeof v==='string'&&/^[1-9][0-9]{1,7}$/.test(v)&&+v>=64&&+v<=10000000;
function status(output){
  const [state,device,...rates]=typeof output==='string'?output.trim().split(/\s+/):[];
  if(validDevice(device)){
    if(state==='idle'&&!rates.length)return {device,active:false};
    if(state==='active'&&rates.length===2&&rates.every(validKbit))return {device,active:true,download:rates[0],upload:rates[1]};
  }
  return {reason:Object.hasOwn(messages,state)?messages[state]:messages.unavailable};
}
const mbps=kbit=>String(Number(kbit)/1000);
function kbit(value){
  if(typeof value!=='string'||!/^\d{1,5}(?:[.,]\d{1,3})?$/.test(value))return null;
  const [whole,fraction='']=value.split(/[.,]/);
  const rate=String(Number(whole)*1000+Number(fraction.padEnd(3,'0')));
  return validKbit(rate)?rate:null;
}
function matches(s,live){
  return live?.device===s.device && live.active===s.enabled &&
    (!s.enabled||(live.download===s.download && live.upload===s.upload));
}
function parse(values,live){
  if(!validDevice(live?.device)||typeof live.active!=='boolean')return {supported:false,reason:live?.reason||messages.unavailable};
  const queues=Object.entries(values?.sqm||{}).filter(([,s])=>s?.['.type']==='queue');
  const custom={supported:false,reason:'This editor supports a single standard CAKE queue. Manage multiple queues and custom scripts in LuCI SQM.'};
  if(queues.length!==1)return custom;
  const [[id,s]]=queues;
  if(!/^[\w]+$/.test(id)||s['.name']!==id||!['0','1'].includes(s.enabled)||
    !validDevice(s.interface)||!validKbit(s.download)||!validKbit(s.upload)||
    s.qdisc!=='cake'||s.script!=='piece_of_cake.qos'||
    ['qdisc_advanced','qdisc_really_really_advanced','use_mq'].some(k=>s[k]!=null&&s[k]!=='0')||
    s.iqdisc_opts||s.eqdisc_opts||s.linklayer&&s.linklayer!=='none')return custom;
  // Only retarget the inactive eth1 queue that ships with sqm-scripts.
  if(s.interface!==live.device&&!(s.enabled==='0'&&id==='eth1'&&s.interface==='eth1'&&s.download==='85000'&&s.upload==='10000'))
    return {supported:false,reason:'The configured queue belongs to another interface. Review the WAN device in LuCI SQM.'};
  const model={supported:true,id,device:live.device,interface:s.interface,enabled:s.enabled==='1',download:s.download,upload:s.upload};
  model.revision=JSON.stringify(model);
  return model;
}
function plan(s,draft){
  if(!s?.supported||typeof draft?.enabled!=='boolean')throw new Error('Refresh and review the saved queue first.');
  const download=kbit(draft.download),upload=kbit(draft.upload);
  if(!download||!upload)throw new Error('Enter both speeds from 0.064 to 10,000 Mbps, with up to three decimal places.');
  const rows=[],values={};
  function change(key,label,before,after,format=x=>x){
    if(before===after)return;
    values[key]=after;
    rows.push({label,before:format(before),after:format(after)});
  }
  change('enabled','Traffic shaping',s.enabled?'1':'0',draft.enabled?'1':'0',x=>x==='1'?'On':'Off');
  if(draft.enabled||download!==s.download||upload!==s.upload)change('interface','WAN device',s.interface,s.device);
  for(const [key,label,value] of [['download','Download limit',download],['upload','Upload limit',upload]])
    change(key,label,s[key],value,x=>mbps(x)+' Mbps');
  return {rows,writes:rows.length?[{config:'sqm',id:s.id,values}]:[]};
}
return baseclass.extend({status,parse,plan,mbps,matches});
