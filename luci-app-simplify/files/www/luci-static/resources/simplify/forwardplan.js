'use strict';
'require baseclass';

// Pure IPv4 DNAT planner. Only project the fields needed to display and compare rules.
const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = v => Array.isArray(v) ? v : [];
const validId = v => typeof v === 'string' && /^[a-zA-Z0-9_]+$/.test(v) &&
  !['__proto__','prototype','constructor'].includes(v);
const protocols = ['tcp','udp','tcp udp'];
const reserved = [22,23,80,443,8080,8443];
const ordinary = new Set(['name','proto','enabled','family','src','dest','target',
  'src_ip','src_dport','dest_ip','dest_port']);
const advanced = 'Manage this advanced rule in LuCI Port Forwards.';
const zoneError = 'A single IPv4 LAN and separate standard LAN and WAN firewall zones are required.';
const stale = 'The firewall or network changed. Refresh and review the rules again.';
const invalidPort = 'Use ports from 1 to 65535, such as 9000 or 9000-9004.';
function requireValid(condition,message) { if (!condition) throw new Error(message); }
const tokens = value => [].concat(value ?? []).flatMap(v => typeof v === 'string' ? v.trim().split(/\s+/) : ['?']);
const nameOK = v => typeof v === 'string' && v === v.trim() &&
  /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+():/-]{0,63}$/u.test(v) &&
  new TextEncoder().encode(v).length <= 96;
const host = v => typeof v === 'string' && v.split('.').length === 4 &&
  v.split('.').every(o => /^(0|[1-9]\d{0,2})$/.test(o) && +o <= 255) &&
  +v.split('.')[0] < 224 && !/^(0\.|127\.|169\.254\.)/.test(v);
const number = v => v.split('.').reduce((a,b) => a*256+Number(b),0);
const bounds = (v,bits) => {
  const size = 2 ** (32 - Number(bits)), start = Math.floor(number(v) / size) * size;
  return [start,start+size-1];
};
const overlap = ([a,b],[c,d]) => a <= d && c <= b;
function sourceOK(v) {
  if (v === '') return true;
  if (typeof v !== 'string' || v.split('/').length > 2) return false;
  const [address,p] = v.split('/');
  return host(address) && (p === undefined ||
    (/^[1-9]\d?$/.test(p) && +p <= 32 && number(address) === bounds(address,p)[0]));
}
function port(v) {
  if (typeof v !== 'string' || !/^[1-9]\d{0,4}(-[1-9]\d{0,4})?$/.test(v)) return null;
  const [first,last=first] = v.split('-').map(Number);
  return first <= last && last <= 65535 ? [first,last] : null;
}
function protocol(v) {
  const raw = tokens(v ?? 'tcpudp').map(v => v.toLowerCase());
  if (raw.length === 1 && raw[0] === 'tcpudp') return 'tcp udp';
  if (raw.length === 1 && ['tcp','udp'].includes(raw[0])) return raw[0];
  return raw.length === 2 && raw.includes('tcp') && raw.includes('udp') ? 'tcp udp' : '';
}
function lanProfile(sections,interfaces) {
  if (!Array.isArray(interfaces)) return '';
  const zones = Object.values(sections).filter(z => z?.['.type'] === 'zone');
  for (const name of ['lan','wan']) {
    const matches = zones.filter(z => z.name === name);
    const z = matches[0], members = tokens(z?.network);
    if (matches.length !== 1 || !members.includes(name) ||
        members.some(n => n !== name && !(name === 'wan' && n === 'wan6')) ||
        z.device != null || z.subnet != null || (z.enabled != null && z.enabled !== '1') ||
        (z.family != null && !['ipv4','any'].includes(z.family)) ||
        zones.some(other => other !== z && tokens(other.network).some(n => members.includes(n)))) return '';
  }
  const lans = interfaces.filter(i => i?.interface === 'lan');
  const addresses = list(lans[0]?.['ipv4-address']), a = addresses[0];
  if (lans.length !== 1 || lans[0].up === false || addresses.length !== 1 ||
      !host(a?.address) || !/^(?:[89]|[12]\d|30)$/.test(String(a.mask))) return '';
  const [lo,hi] = bounds(a.address,a.mask);
  const privateSubnet = [['10.0.0.0',8],['172.16.0.0',12],['192.168.0.0',16]]
    .some(([ip,p]) => { const [x,y]=bounds(ip,p); return lo >= x && hi <= y; });
  if (!privateSubnet || number(a.address) === lo || number(a.address) === hi) return '';
  for (const iface of interfaces) {
    if (!obj(iface)) return '';
    for (const entry of [...(iface === lans[0] ? [] : list(iface['ipv4-address'])),
        ...list(iface.inactive?.['ipv4-address'])]) {
      if (host(entry?.address) && overlap([lo,hi],bounds(entry.address,entry.mask ?? 32))) return '';
    }
  }
  return a.address + '/' + a.mask;
}
function checkRule(r,lan) {
  requireValid(nameOK(r.name),'Enter a rule name of up to 64 characters starting with a letter or number.');
  requireValid(protocols.includes(r.proto),'Choose TCP, UDP or both protocols.');
  const outside = port(r.external), inside = port(r.internal);
  requireValid(outside && inside,invalidPort);
  requireValid(outside[1]-outside[0] === inside[1]-inside[0],
    'The WAN and LAN ranges must contain the same number of ports.');
  requireValid(!reserved.some(n => n >= outside[0] && n <= outside[1]),
    'Choose a WAN port outside the router management ports 22, 23, 80, 443, 8080 and 8443.');
  const [router,bits] = lan.split('/'), [lo,hi] = bounds(router,bits);
  requireValid(host(r.ip) && r.ip !== router && number(r.ip) > lo && number(r.ip) < hi,
    'Choose a device on this LAN. The router, network and broadcast addresses are unavailable.');
  requireValid(sourceOK(r.source),
    'Enter an IPv4 address, a network such as 192.0.2.0/24, or leave the source empty for any address.');
  requireValid(typeof r.enabled === 'boolean','Choose whether this rule should be enabled.');
}
// Unknown WAN match conditions reserve the entire affected port or protocol space.
// Disjoint source restrictions alone never justify two overlapping WAN mappings.
function claim(raw,id,enabled) {
  if (!enabled || raw.family === 'ipv6' || String(raw.target).toUpperCase() === 'SNAT' ||
      (raw.src && !tokens(raw.src).some(zone => zone === 'wan' || zone === '*'))) return null;
  const protos = tokens(raw.proto);
  if (protos.length && protos.every(p => ['icmp','icmpv6','esp','ah','gre'].includes(p))) return null;
  const ports = typeof raw.src_dport === 'string' ? port(raw.src_dport.replace(':','-')) : null;
  return {id,proto:protocol(raw.proto) || 'tcp udp',ports:ports || [1,65535]};
}
function project(id,v,lan) {
  const r = {
    id:validId(id) ? id : '', name:nameOK(v.name) ? v.name : 'Advanced rule',
    proto:protocol(v.proto) || 'Other', external:port(v.src_dport) ? v.src_dport : 'Other',
    ip:host(v.dest_ip) ? v.dest_ip : 'Other',
    internal:port(v.dest_port ?? v.src_dport) ? (v.dest_port ?? v.src_dport) : 'Other',
    source:sourceOK(v.src_ip ?? '') ? v.src_ip ?? '' : 'Other',
    enabled:!['0','false','off','no'].includes(v.enabled), editable:false, reason:advanced
  };
  if (!lan) { r.reason=zoneError; return r; }
  if (!r.id || (v['.name'] != null && v['.name'] !== id) || !nameOK(v.name) ||
      v.src !== 'wan' || v.dest !== 'lan' || ![undefined,'DNAT','dnat'].includes(v.target) ||
      ![undefined,'ipv4'].includes(v.family) || ![undefined,'0','1'].includes(v.enabled) ||
      Object.keys(v).some(k=>!k.startsWith('.') && !ordinary.has(k))) return r;
  try { checkRule(r,lan); r.editable=true; r.reason=''; }
  catch (_) { /* Keep unsupported redirects visible and read-only. */ }
  return r;
}
function parse(values,interfaces) {
  const sections = obj(values?.firewall) ? values.firewall : {};
  const lan = lanProfile(sections,interfaces);
  const rules=[], claims=[], implicitPorts=[];
  for (const [id,entry] of Object.entries(sections)) {
    // Preserve ports explicitly opened for router services on WAN, including
    // nonstandard administration ports declared in firewall input rules.
    if (entry?.['.type'] === 'rule' && !entry.dest && entry.src === 'wan' &&
        entry.family !== 'ipv6' && entry.target === 'ACCEPT' &&
        !['0','false','off','no'].includes(entry.enabled)) {
      for (const raw of tokens(entry.dest_port)) {
        const range = port(raw.replace(':','-'));
        const c = range && claim({...entry,src_dport:raw},'',true);
        if (c) claims.push({...c,service:true});
      }
    }
    if (entry?.['.type'] !== 'redirect') continue;
    const rule = project(id,entry,lan);
    rules.push(rule);
    if (rule.editable && entry.dest_port == null) implicitPorts.push(id);
    const c = claim(entry,rule.id,rule.enabled);
    if (c) claims.push(c);
  }
  const ids = Object.keys(sections).filter(validId).sort();
  const revision = JSON.stringify([lan,rules,claims,ids,implicitPorts]);
  return {supported:!!lan,reason:lan ? '' : zoneError,revision,lan,rules};
}
const labels = {name:'Rule name',proto:'Protocol',external:'WAN port',ip:'LAN device',
  internal:'LAN port',source:'Allowed source',enabled:'Status'};
function display(r,k) {
  if (!r) return '—';
  if (k === 'proto') return r.proto === 'tcp udp' ? 'TCP and UDP' : r.proto.toUpperCase();
  if (k === 'enabled') return r.enabled ? 'Enabled' : 'Disabled';
  return r[k] || 'Any IPv4 address';
}
function plan(s,d) {
  requireValid(s?.supported === true,zoneError);
  requireValid(obj(d) && validId(d.id) && ['add','edit','delete','toggle'].includes(d.op),stale);
  let view;
  try { view = JSON.parse(s.revision); } catch (_) { throw new Error(stale); }
  requireValid(Array.isArray(view) && view[0] === s.lan && JSON.stringify(view[1]) === JSON.stringify(s.rules) &&
    (d.revision === undefined || d.revision === s.revision),stale);
  const [,rules,claims,ids,implicit] = view;
  const {id,op} = d, adding = op === 'add', deleting = op === 'delete';
  const old = rules.find(r=>r.id===id);
  if (adding) requireValid(/^smo_[0-9a-f]{12}$/.test(id) && !ids.includes(id),stale);
  else requireValid(old && old.editable,advanced);
  let next = null;
  if (!deleting) {
    if (op === 'toggle') next = {...old,enabled:d.enabled};
    else next = {source:'',...old,...d};
    checkRule(next,s.lan);
    if (next.enabled) {
      const match = claims.find(c => c.id !== id && c.proto.split(' ').some(p => next.proto.split(' ').includes(p))
        && overlap(port(next.external),c.ports));
      requireValid(!match,match?.service ? 'A router service uses this WAN port. Choose another port.' :
        'An enabled WAN redirect already uses this port and protocol. Choose another port.');
    }
  }
  const rows = [];
  for (const [key,label] of Object.entries(labels)) {
    if (old && next && old[key] === next[key]) continue;
    rows.push({label:op==='toggle' ? 'Status for '+old.name : label,
      before:display(old,key),after:display(next,key)});
  }
  requireValid(rows.length,'No port forwarding settings have changed.');
  if (deleting) return {rows,writes:[{config:'firewall',op:'delete',id}]};
  const fields = adding ? {src:'wan',dest:'lan',target:'DNAT',family:'ipv4'} : {};
  const options = {name:'name',proto:'proto',external:'src_dport',ip:'dest_ip',
    internal:'dest_port',source:'src_ip',enabled:'enabled'};
  for (const [key,option] of Object.entries(options)) {
    if (adding && key === 'source' && !next.source) continue;
    if (old && old[key] === next[key] &&
        !(key === 'internal' && implicit.includes(id) && old.external !== next.external)) continue;
    fields[option] = key === 'enabled' ? (next.enabled ? '1' : '0') : next[key];
  }
  return {rows,writes:[adding ? {config:'firewall',op:'add',id,type:'redirect',values:fields} :
    {config:'firewall',id,values:fields}]};
}
return baseclass.extend({parse,plan});
