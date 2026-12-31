'use strict';
'require baseclass';

// Project just the fields owned by the system editor. Never send raw UCI sections to the view.
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const validID=v=>/^[a-zA-Z0-9_]+$/.test(v)&&!['__proto__','prototype','constructor'].includes(v);
const zoneID=v=>typeof v==='string'&&v.length<=128&&/^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(v);
const zoneRule=v=>typeof v==='string'&&v.length<=192&&/^[A-Za-z0-9<>+.,:\/-]+$/.test(v);
const unsupported='Manage this system configuration in advanced LuCI settings.';
const bool=(v,fallback)=>v===undefined?fallback:['1','yes','on','true'].includes(v)?true:['0','no','off','false'].includes(v)?false:null;
const validHost=v=>typeof v==='string'&&v.length<=253&&!/^[\d.]+$/.test(v)&&
  v.split('.').every(k=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(k));
function serverKey(v){
  if(validHost(v))return v.toLowerCase();
  if(typeof v!=='string'||v.length>45)return null;
  if(v.split('.').length===4&&v.split('.').every(x=>/^(?:0|[1-9]\d{0,2})$/.test(x)&&+x<=255))return v;
  if(v.includes(':')&&/^[A-Fa-f0-9:.]+$/.test(v)){
    try{return new URL('http://['+v+']/').hostname;}catch{}
  }
  return null;
}
function zones(list){
  const known=Object.create(null);
  known.UTC='GMT0';
  if(obj(list))for(const [name,entry] of Object.entries(list)){
    if(name.includes('/')&&zoneID(name)&&zoneRule(entry?.tzstring))known[name]=entry.tzstring;
  }
  return known;
}
function parse(values,list,service){
  const sections=values?.system;
  const stop={supported:false,reason:unsupported};
  if(!obj(sections))return stop;
  const entries=Object.entries(sections).filter(([,s])=>s?.['.type']==='system');
  if(entries.length!==1)return stop;
  const [id,sys]=entries[0],host=sys.hostname??'OpenWrt',zone=(sys.zonename??'UTC');
  if(!validID(id)||(sys['.name']!=null&&sys['.name']!==id)||!validHost(host)||host.length>63||
      typeof zone!=='string'||!zoneID(zone.replaceAll(' ','_'))||!zoneRule(sys.timezone??'GMT0'))return stop;
  const known=zones(list), name=zone.replaceAll(' ','_');
  const model={supported:true,id,hostname:host,zone:name,known,
    customZone:known[name]!== (sys.timezone??'GMT0'),ntp:false,enabled:false,servers:[]};
  const clock=sections.ntp;
  const peers=clock?.server===undefined?[]:clock.server;
  const enabled=bool(clock?.enabled,true),dhcp=bool(clock?.use_dhcp,true);
  if(clock?.['.type']==='timeserver'&&(!clock['.name']||clock['.name']==='ntp')&&!clock['.anonymous']&&
      enabled!==null&&dhcp!==null&&bool(clock.enable_server,false)===false&&service?.enabled===true&&
      Array.isArray(peers)&&peers.length<=16&&peers.every(serverKey)){
    Object.assign(model,{ntp:true,enabled,dhcp,servers:peers.slice()});
  }
  model.revision=JSON.stringify([id,sys.hostname,sys.zonename,sys.timezone,model.ntp,model.enabled,model.dhcp,model.servers]);
  return model;
}
function plan(s,draft){
  if(!s?.supported||!obj(draft))throw new Error(unsupported);
  const {hostname,zone,enabled,servers}=draft;
  if(!validHost(hostname)||hostname.length>63)
    throw new Error('Enter a hostname of up to 63 characters. Use letters, digits and hyphens, with optional dots between labels.');
  const rows=[],writes=[],system={},ntp={};
  const add=(label,before,after)=>rows.push({label,before,after});
  if(hostname!==s.hostname){
    add('Hostname',s.hostname,hostname);
    system.hostname=hostname;
  }
  if(zone!==s.zone){
    if(!zoneID(zone)||!Object.hasOwn(s.known,zone))throw new Error('Choose a time zone from the router’s list.');
    add('Time zone',s.zone+(s.customZone?' (custom)':''),zone);
    system.zonename=zone;
    system.timezone=s.known[zone];
  }
  if(typeof enabled!=='boolean'||!Array.isArray(servers))throw new Error(unsupported);
  if(enabled!==s.enabled||!same(servers,s.servers)){
    if(!s.ntp)throw new Error('Manage this time service in advanced LuCI settings.');
    if(enabled!==s.enabled){
      add('Automatic time sync',s.enabled?'On':'Off',enabled?'On':'Off');
      ntp.enabled=enabled?'1':'0';
    }
    if(enabled&&!s.dhcp&&!servers.length)throw new Error('Enter at least one time server. DHCP time servers are disabled.');
    if(!same(servers,s.servers)){
      if(!enabled)throw new Error('Enable automatic time sync to change the server list.');
      if(servers.length>16)throw new Error('Enter up to 16 time servers.');
      const keys=Array.from(servers,serverKey);
      if(keys.some(k=>!k))throw new Error('Enter one hostname, IPv4 address or IPv6 address per line, without ports or URLs.');
      if(new Set(keys).size!==keys.length)throw new Error('Remove duplicate time servers.');
      add('NTP servers',s.servers.join('\n')||'DHCP only',servers.join('\n')||'DHCP only');
      ntp.server=servers.length?servers.slice():'';
    }
  }
  if(Object.keys(system).length)writes.push({config:'system',id:s.id,values:system});
  if(Object.keys(ntp).length)writes.push({config:'system',id:'ntp',values:ntp});
  return {rows,writes};
}
return baseclass.extend({parse,plan});
