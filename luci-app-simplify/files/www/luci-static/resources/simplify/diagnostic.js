'use strict';
'require baseclass';

function checks(dump,report){
  const rows=[];
  const result=(key,title,icon,ok,note,route)=>rows.push({key,title,icon,ok,note,route});
  const find=name=>Array.isArray(dump?.interface)?dump.interface.find(i=>i?.interface===name):null;
  for(const key of ['lan','wan']){
    const net=find(key),lan=key==='lan';
    const ip=net?.['ipv4-address']?.[0]?.address;
    const valid=typeof ip==='string'&&/^[0-9]{1,3}(?:\.[0-9]{1,3}){3}$/.test(ip);
    const ok=typeof net?.up==='boolean'?net.up&&valid:null;
    const device=/^[a-zA-Z0-9._-]{1,30}$/.test(net?.l3_device||'')?net.l3_device:'';
    const note=ok?[ip,device].filter(Boolean).join(' · '):ok===null?'No interface status received.':
      net.up?'No IPv4 address assigned.':'Interface is down. Check the connection.';
    result(key,lan?'Local network':'WAN connection',lan?'network':'globe',ok,note,lan?'network':'internet');
  }
  for(const [key,title,icon,yes,no,route] of [
    ['gateway','WAN gateway','route','Replied to a single ping.','No reply. The gateway may block ping.','internet'],
    ['dns','Local DNS','server','The router resolved localhost.','No local DNS answer. Check the resolver.','network'],
    ['wifi','Wi-Fi access point','wifi','At least one access point is active.','No active access point detected.','wifi'],
    ['firewall','Firewall','shield-check','Input and forwarding hooks are active.','A firewall hook is missing. Review protection.','firewall']
  ]){
    const value=typeof report==='string'?report.split('\n').find(v=>v.startsWith(key+' ')):'';
    const ok=value===key+' yes'?true:value===key+' no'?false:null;
    result(key,title,icon,ok,ok===null?'Check unavailable on this router.':ok?yes:no,route);
  }
  return rows;
}
const ranks=['emerg','alert','crit','err','warn','warning','notice','info','debug'];
function events(raw){
  if(typeof raw!=='string'||raw.length>50000)throw new Error('Unexpected log response');
  const entries=[];
  for(const line of raw.split('\n').slice(-121)){
    const parts=line.split('\t');
    if(parts.length!==4)continue;
    const [stamp,pri,source,text]=parts;
    if(!/^[A-Za-z]{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(stamp)||
       !/^[a-z0-9]+\.[a-z]+$/.test(pri)||pri.length>26||!/^[A-Za-z0-9._-]{1,36}$/.test(source)||
       !/^[ -~]{1,260}$/.test(text))continue;
    const [facility,level]=pri.split('.'),index=ranks.indexOf(level);
    if(index<0)continue;
    const group=index<=3?'error':index<=5?'warning':level;
    const message=/password|secret|token|authorization|cookie|bearer|credential|sessionid|private key/i.test(text)?'Sensitive details hidden':text;
    entries.push({stamp,source,level,facility,group,message});
  }
  if(raw.trim()&&!entries.length)throw new Error('Log format unavailable');
  return entries.slice(-120).reverse();
}
function filter(entries,q,level,source){
  const search=q.trim().toLowerCase().slice(0,100);
  return entries.filter(e=>(!level||e.group===level)&&(!source||e.source===source)&&
    [e.stamp,e.source,e.level,e.facility,e.message].join(' ').toLowerCase().includes(search));
}
return baseclass.extend({checks,events,filter});
