'use strict';
'require baseclass';

// Each restriction is one named fw4 rule. Leave custom policies in LuCI.
const own=id=>/^smo_ac_[a-f0-9]{12}$/.test(id);
const validMac=m=>typeof m==='string'&&/^[0-9A-F][02468ACE](:[0-9A-F]{2}){5}$/.test(m)&&m!=='00:00:00:00:00:00';
const validName=n=>typeof n==='string'&&/^[\p{L}\p{N} _().'-]{1,48}$/u.test(n)&&n===n.trim();
const validTime=t=>typeof t==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const time=(t,d)=>{const m=(Number(t.slice(0,2))*60+Number(t.slice(3,5))+d+1440)%1440;
  return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')};
const when=r=>r.timed?r.start+' – '+r.end+' daily':'Until resumed';
function project(id,s){
  if(s['.type']!=='rule'||s['.anonymous']===true||s['.name']&&s['.name']!==id||
    Object.keys(s).some(k=>!k.startsWith('.')&&!['name','enabled','src','dest','proto','src_mac','target','start_time','stop_time'].includes(k))||
    !validName(s.name)||!validMac(s.src_mac)||s.src!=='lan'||s.dest!=='wan'||s.proto!=='all'||
    s.target!=='REJECT'||!['0','1'].includes(s.enabled))return null;
  const timed=s.start_time!==undefined||s.stop_time!==undefined;
  let start='',end='';
  if(timed){
    if(typeof s.start_time!=='string'||typeof s.stop_time!=='string')return null;
    start=s.start_time.slice(0,5);
    const stop=s.stop_time.slice(0,5);
    if(!validTime(start)||!validTime(stop)||s.start_time!==start+':00'||s.stop_time!==stop+':59')return null;
    end=time(stop,1);
    if(start===end)return null;
  }
  return {id,name:s.name,mac:s.src_mac,enabled:s.enabled==='1',timed,start,end};
}
function parse({firewall}={}){
  const all=Object.entries(firewall||{}),ids=Object.keys(firewall||{}),rules=[];
  const zones=['lan','wan'].every(n=>all.filter(([,s])=>s?.['.type']==='zone'&&s.name===n&&
    [undefined,'1','yes','true','on'].includes(s.enabled)).length===1);
  let skipped=0;
  for(const [id,s] of all)if(own(id)){
    const rule=s&&project(id,s);
    if(rule)rules.push(rule);else skipped++;
  }
  return {supported:zones,reason:zones?'':'This feature requires active lan and wan firewall zones.',rules,ids,skipped,
    revision:JSON.stringify([zones,ids,rules,skipped])};
}
function plan(m,d){
  const prev=m.rules.find(r=>r.id===d.id),adding=d.op==='add';
  if(!m.supported||!own(d.id)||!['add','edit','toggle','delete'].includes(d.op)||
     (adding?m.ids.includes(d.id):!prev))throw new Error('Refresh and choose a supported rule.');
  const write={config:'firewall',type:'rule',id:d.id,op:adding?'add':d.op==='delete'?'delete':'set'};
  const rows=[];
  const next=d.op==='delete'?null:d.op==='toggle'?{...prev,enabled:d.enabled}:{
    ...d,mac:String(d.mac||'').trim().toUpperCase(),name:String(d.name||'').trim()};
  if(next){
    if(!validName(next.name))throw new Error('Enter a short name using letters, numbers, spaces or basic punctuation.');
    if(!validMac(next.mac))throw new Error('Use the device’s unicast MAC address, for example 02:11:22:33:44:55.');
    if(typeof next.timed!=='boolean'||typeof next.enabled!=='boolean')throw new Error('Check the access settings.');
    if(next.timed&&(!validTime(next.start)||!validTime(next.end)||next.start===next.end))throw new Error('Choose different start and end times.');
    if(next.enabled&&m.rules.some(r=>r.id!==next.id&&r.enabled&&r.mac===next.mac&&r.timed===next.timed&&when(r)===when(next)))
      throw new Error('An identical restriction is already enabled for this device.');
    const values={name:next.name,src:'lan',dest:'wan',proto:'all',target:'REJECT',src_mac:next.mac,enabled:next.enabled?'1':'0'};
    if(next.timed){values.start_time=next.start+':00';values.stop_time=time(next.end,-1)+':59'}
    else if(prev?.timed){values.start_time='';values.stop_time=''}
    write.values=values;
  }
  for(const [label,read] of [['Rule',r=>r.name],['Device',r=>r.mac],['Block internet',when],['Restriction',r=>r.enabled?'Enabled':'Disabled']]){
    const before=prev?read(prev):'',after=next?read(next):'';
    if(before!==after)rows.push({label,before,after});
  }
  return {rows,writes:rows.length?[write]:[]};
}
return baseclass.extend({parse,plan});
