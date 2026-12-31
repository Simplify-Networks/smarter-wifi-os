'use strict';
'require baseclass';

// Only this exact template is managed. The AP stays disabled until a separate,
// reviewed operation verifies that the bridge and both firewall chains are up.
const name='smo_guest',bridge='br-smo-guest',gateway='192.168.77.1';
const obj=o=>o&&typeof o==='object'&&!Array.isArray(o);
const list=v=>v==null?[]:Array.isArray(v)?v:[v];
const words=v=>list(v).flatMap(s=>String(s).split(/\s+/));
const unset=v=>v==null||['0','off','no','false'].includes(v);
const keyOk=k=>typeof k==='string'&&/^[\x20-\x7e]{12,63}$/.test(k)&&k===k.trim();
const ssidOk=s=>typeof s==='string'&&s.length>0&&s===s.trim()&&
  !/[\ud800-\udfff]/u.test(s)&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(s)&&new TextEncoder().encode(s).length<=32;
const baseline=[
 ['network','smo_guest_br','device',{name:bridge,type:'bridge',bridge_empty:'1',ipv6:'0'}],
 ['network',name,'interface',{device:bridge,proto:'static',ipaddr:gateway,netmask:'255.255.255.0',delegate:'0'}],
 ['dhcp',name,'dhcp',{interface:name,start:'100',limit:'100',leasetime:'4h',dhcpv4:'server',dhcpv6:'disabled',ra:'disabled',ndp:'disabled'}],
 ['firewall',name,'zone',{name,network:name,input:'REJECT',output:'ACCEPT',forward:'REJECT'}],
 ['firewall','smo_guest_dns','rule',{name:'Guest DNS',src:name,proto:'tcp udp',dest_port:'53',family:'ipv4',target:'ACCEPT'}],
 ['firewall','smo_guest_dhcp','rule',{name:'Guest DHCP',src:name,proto:'udp',dest_port:'67',family:'ipv4',target:'ACCEPT'}],
 ['firewall','smo_guest_wan','forwarding',{src:name,dest:'wan',family:'ipv4'}]
];
const baseAP={network:name,mode:'ap',encryption:'psk2',isolate:'1',bridge_isolate:'1'};
function check(ok,reason){
  if(!ok)throw new Error(reason||'The existing configuration needs advanced LuCI settings. No guest changes are available.');
}
function sameSection(section,id,type,values){
  return section?.['.type']===type&&!section['.anonymous']&&(!section['.name']||section['.name']===id)&&
    Object.keys(section).filter(k=>!k.startsWith('.')).length===Object.keys(values).length&&
    Object.entries(values).every(([k,v])=>section[k]===v);
}
function overlap(address,prefix){
  const [ip,bits]=address.split('/');
  const parts=ip.split('.');
  check(parts.length===4&&parts.every(v=>/^\d{1,3}$/.test(v)&&+v<256));
  let mask=bits??prefix??32;
  if(typeof mask==='string'&&mask.includes('.')){
    const bytes=mask.split('.');
    check(bytes.length===4&&bytes.every(v=>/^\d{1,3}$/.test(v)&&+v<256));
    mask=32-Math.log2(2**32-bytes.reduce((v,n)=>v*256+Number(n),0));
  }
  check(Number.isInteger(+mask)&&+mask>=0&&+mask<=32);
  const size=2**(32-Math.min(24,+mask));
  const group=a=>Math.floor(a.reduce((v,n)=>v*256+Number(n),0)/size);
  check(group(parts)!==group(gateway.split('.')),'The reserved guest range 192.168.77.0/24 overlaps another network. Review interfaces in LuCI.');
}
function parse(v,interfaces){
  try{
    check(['network','dhcp','wireless','firewall'].every(pkg=>obj(v?.[pkg]))&&Array.isArray(interfaces));
    const ap=v.wireless[name],exists=!!ap;
    const reserved='The guest network is incomplete or was customised. Check the reserved guest sections in LuCI.';
    for(const [pkg,id,type,fields] of baseline){
      const existing=v[pkg][id];
      check(exists?sameSection(existing,id,type,fields):existing===undefined,reserved);
    }
    const other=pkg=>Object.entries(v[pkg]).filter(([id])=>!baseline.some(([p,n])=>pkg===p&&n===id));
    for(const [,s] of other('network')){
      check(![s.name,s.device,s.interface,...words(s.ports),...words(s.ifname)].includes(bridge)&&!words(s.interface).includes(name)&&s.device!=='@'+name);
      if(s['.type']==='interface')for(const address of list(s.ipaddr))overlap(address,s.netmask);
      if(s['.type']==='route'&&s.target!=='0.0.0.0/0'&&s.target!=='0.0.0.0')overlap(s.target,s.netmask);
    }
    for(const net of interfaces){
      if(exists&&net.interface===name)continue;
      check(net.interface!==name&&net.device!==bridge&&net.l3_device!==bridge);
      for(const a of [...list(net['ipv4-address']),...list(net.inactive?.['ipv4-address'])])overlap(a.address,a.mask);
      for(const r of list(net.route))if(r.mask>0&&r.target?.includes('.'))overlap(r.target,r.mask);
    }
    const dns=other('dhcp').map(([,s])=>s).filter(s=>s['.type']==='dnsmasq');
    check(dns.length===1&&!dns[0].interface&&!dns[0].notinterface&&unset(dns[0].disabled));
    for(const [,s] of other('dhcp'))check(!words(s.interface).includes(name));
    const fw=other('firewall').map(([,s])=>s);
    const defaults=fw.filter(s=>s['.type']==='defaults');
    check(defaults.length===1&&['REJECT','DROP'].includes(defaults[0].input)&&['REJECT','DROP'].includes(defaults[0].forward));
    const zones=fw.filter(s=>s['.type']==='zone');
    check(zones.length===2&&['lan','wan'].every(z=>zones.some(s=>s.name===z&&words(s.network).includes(z)&&unset(s.disabled)&&s.enabled!=='0')));
    for(const s of fw){
      check(['defaults','zone','rule','forwarding','redirect'].includes(s['.type']));
      if(s['.type']==='zone')check(!s.device&&!s.subnet&&words(s.network).every(n=>s.name==='lan'?n==='lan':['wan','wan6'].includes(n)));
      else if(s['.type']!=='defaults')check(['wan','lan'].includes(s.src)&&!words(s.dest).includes(name)&&s.extra==null&&
        (s.dest!=='*'||(s['.type']==='rule'&&s.family==='ipv6'&&s.proto==='icmp')));
    }
    const aps=Object.entries(v.wireless).filter(([id,s])=>id!==name&&s['.type']==='wifi-iface').map(([,s])=>s);
    check(!aps.some(a=>words(a.network).includes(name)||a.ifname===bridge));
    const radios=Object.entries(v.wireless).filter(([id,r])=>r['.type']==='wifi-device'&&/^radio\d+$/.test(id)&&
      r.type==='mac80211'&&['2g','5g'].includes(r.band)&&unset(r.disabled)&&aps.some(a=>a.device===id&&a.mode==='ap'&&
        unset(a.disabled)&&words(a.network).length===1&&words(a.network)[0]==='lan'));
    const choice=exists?radios.find(([id])=>id===ap.device):radios.find(([,r])=>r.band==='2g')||radios[0];
    check(choice,'Enable a supported 2.4 or 5 GHz home access point in Wi-Fi settings first.');
    const [radio,device]=choice,others=aps.map(s=>s.ssid).filter(s=>typeof s==='string');
    if(exists){
      check(sameSection(ap,name,'wifi-iface',{...baseAP,device:radio,ssid:ap.ssid,key:ap.key,disabled:ap.disabled})&&
        ['0','1'].includes(ap.disabled)&&keyOk(ap.key)&&ssidOk(ap.ssid)&&!others.includes(ap.ssid),reserved);
    }
    const model={supported:true,exists,enabled:exists&&ap.disabled==='0',ssid:exists?ap.ssid:'Simplify Guest',
      radio,band:device.band==='2g'?'2.4 GHz':'5 GHz',others};
    return {...model,revision:JSON.stringify(model)};
  }catch(e){
    return {supported:false,reason:e instanceof TypeError?'Unable to interpret this router configuration. Review it in LuCI.':e.message};
  }
}
function plan(s,draft){
  check(s?.supported&&obj(draft));
  const {ssid,key,enabled}=draft;
  check(ssidOk(ssid),'Choose a guest name of 1–32 UTF-8 bytes without control characters or surrounding spaces.');
  check(!s.others.includes(ssid),'Use a different name from your other Wi-Fi networks.');
  check(keyOk(key)||(s.exists&&key===''),'Use 12–63 printable ASCII characters without leading or trailing spaces.');
  check(typeof enabled==='boolean'&&(s.exists||!enabled),'Set up the isolated network before enabling guest Wi-Fi.');
  const rows=[],writes=[];
  const row=(label,before,after)=>rows.push({label,before,after});
  if(!s.exists){
    for(const [config,id,type,values] of baseline)writes.push({config,id,type,op:'add',values:{...values}});
    writes.push({config:'wireless',id:name,type:'wifi-iface',op:'add',values:{...baseAP,device:s.radio,ssid,key,disabled:'1'}});
    row('Guest network','Not configured',ssid+' · Off');
    row('Address pool','None','192.168.77.100–199 · 4 hours');
    row('Access','None','WAN only · router DNS and DHCP · client isolation');
  }else{
    const values={};
    if(ssid!==s.ssid){row('Guest name',s.ssid,ssid);values.ssid=ssid}
    if(enabled!==s.enabled){row('Broadcast',s.enabled?'On':'Off',enabled?'On':'Off');values.disabled=enabled?'0':'1'}
    if(key)values.key=key;
    if(Object.keys(values).length)writes.push({config:'wireless',id:name,op:'set',values});
  }
  if(key)row('WPA2 password',s.exists?'Saved':'None','New password');
  check(writes.length,'There are no changes to apply.');
  return {rows,writes};
}
return baseclass.extend({parse,plan});
