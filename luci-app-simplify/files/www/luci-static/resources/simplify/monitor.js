'use strict';
'require baseclass';

// Per-page observations. Never persist telemetry or retain full adapter snapshots.
const finite=Number.isFinite;
const reset=(now,old)=>finite(now)&&finite(old)&&now<old;
function traffic(interval){
  let interfaces=new Map();
  function sample(s){
    const next=new Map();
    for(const w of s.wan){
      if(next.has(w.name))continue;
      const old=interfaces.get(w.name),t=s.timestamp;
      const row={name:w.name,device:w.device,up:w.up,uptime:w.uptime,proto:w.proto,
        rx:w.rxBytes,tx:w.txBytes,boot:s.uptime,t,points:[]};
      const ms=old?t-old.t:0;
      const rateOK=w.up===true&&w.device&&old?.up===true&&w.device===old.device&&
        ms>0&&ms<=interval*3&&!reset(s.uptime,old.boot)&&!reset(w.uptime,old.uptime)&&
        [row.rx,row.tx,old.rx,old.tx].every(v=>Number.isSafeInteger(v)&&v>=0)&&
        row.rx>=old.rx&&row.tx>=old.tx;
      if(rateOK){
        const rate=k=>(row[k]-old[k])*8000/ms;
        row.points=old.points.filter(p=>t-p.to<900000).slice(-359);
        row.points.push({from:old.t,to:t,rx:rate('rx'),tx:rate('tx')});
      }
      next.set(w.name,row);
    }
    interfaces=next;
    return [...next.values()];
  }
  function windowStats(row,seconds){
    const start=row.t-seconds*1000;
    const points=row.points.filter(p=>p.to>start).map(p=>({...p,from:Math.max(p.from,start)}));
    const elapsed=points.length?row.t-points[0].from:0;
    function stats(key){
      if(!elapsed)return {rate:null,peak:null,mean:null};
      return {rate:points.at(-1)[key],peak:Math.max(...points.map(p=>p[key])),
        mean:points.reduce((n,p)=>n+p[key]*(p.to-p.from),0)/elapsed};
    }
    return {points,elapsed,rx:stats('rx'),tx:stats('tx')};
  }
  return {sample,windowStats,clear:()=>interfaces.clear()};
}

function inbox(){
  const entries=[],last=new Map();
  let counter=0,uptime=null,clients=null,high=false;
  function update(s){
    function add(category,title,detail,route,alert=false){
      const e={id:++counter,at:s.timestamp,category,title,detail,route,alert,read:false};
      entries.unshift(e);
      if(entries.length>80){
        const i=entries.findLastIndex(v=>!v.alert);
        entries.splice(i,1);
      }
      return e;
    }
    function track(key,value,category,title,detail,route,alert=false,show=true){
      const previous=last.get(key);
      if(value===previous?.value)return;
      if(previous?.entry)previous.entry.alert=false;
      const entry=previous||show?add(category,title,detail,route,alert):null;
      last.set(key,{value,entry});
    }
    const warn=s.warnings;
    track('partial',!!warn.length,'System',warn.length?'Some readings unavailable':'Readings restored',
      warn.length?'Check the connection and LuCI read permissions.':'The router returned all requested readings.',
      'diagnostics',!!warn.length,!!warn.length);
    if(reset(s.uptime,uptime))add('System','Router uptime reset','The reported uptime decreased since the previous reading.','system');
    if(finite(s.uptime))uptime=s.uptime;
    const m=s.memory;
    if(m.total>0&&finite(m.available)&&m.available>=0&&m.available<=m.total){
      const ratio=m.available/m.total;
      high=ratio<=(high?0.15:0.10);
      track('memory',high,'System',high?'Available memory is low':'Memory recovered',
        high?'Available memory fell to 10% or less. This alert clears above 15%.':'Available memory is above 15%.','dashboard',high,high);
    }
    if(!warn.includes('network.interface.dump')){
      const active=s.wan.filter(w=>w.up===true);
      const routed=active.filter(w=>w.default4||w.default6);
      if(routed.length){
        track('wan','route','Network','WAN route available','An active uplink has a default route. Internet access is untested.','traffic');
      }else if(!s.wan.some(w=>w.up==null)){
        track('wan',active.length?'missing':'down','Network',active.length?'No default route':'No active uplink',
          active.length?'An uplink is up without a main default route.':'Check the cable and WAN connection settings.','internet',true);
      }
    }
    if(!warn.some(v=>v==='iwinfo.devices'||v==='iwinfo.info'||v==='network.device.status')){
      const ap=s.wifi.filter(w=>w.up===true);
      if(ap.length||!s.wifi.length){
        track('wifi',!!ap.length,'Wi-Fi',ap.length?'Wi-Fi is active':'No active Wi-Fi reported',
          ap.length?'An access point is running.':'The router did not report an active access point.','wifi');
      }
      const valid=ap.length>0&&ap.length===s.wifi.length&&ap.every(w=>finite(w.clientCount))&&!warn.includes('iwinfo.assoclist');
      const total=valid?ap.reduce((n,w)=>n+w.clientCount,0):null;
      if(total!==null&&clients!==null&&clients!==total){
        add('Wi-Fi','Wi-Fi connections changed','Associated links changed from '+clients+' to '+total+'. One device can use multiple links.','devices');
      }
      clients=total;
    }else clients=null;
  }
  function list(filter='',category=''){
    return entries.filter(e=>(!category||e.category===category)&&
      (!filter||filter==='unread'&&!e.read||filter==='alert'&&e.alert||filter==='read'&&e.read));
  }
  function mark(id,read=true){
    for(const e of entries)if(id===undefined||e.id===id)e.read=read;
  }
  return {update,list,mark};
}
return baseclass.extend({traffic,inbox});
