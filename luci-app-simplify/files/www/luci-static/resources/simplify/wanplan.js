'use strict';
'require baseclass';

// This module has no RPC access, shared UCI cache or retained credential state.
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = v => Array.isArray(v) ? v : [];
const modes = { dhcp: 'DHCP', static: 'Static IPv4', pppoe: 'PPPoE' };
const advanced = 'Use LuCI Interfaces for this WAN profile to preserve its advanced settings.';
const stale = 'The network settings changed. Refresh and review them again.';
const manual = 'The WAN gateway is set by a separate route. Keep that gateway on the same subnet or manage the route in LuCI.';
const unsupported = () => { throw new Error(advanced); };
function check(ok, message) { if (!ok) throw new Error(message); }
const numeric = (v, max) => typeof v === 'string' && /^(0|[1-9]\d{0,4})$/.test(v) && Number(v) <= max;
const name = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/.test(v) && v !== 'lo';
const ip = v => typeof v === 'string' && v.split('.').length === 4 &&
  v.split('.').every(n => numeric(n,255));
const host = v => ip(v) && !/^(0\.|127\.|169\.254\.)/.test(v) && Number(v.split('.')[0]) < 224;
const integer = v => v.split('.').reduce((n,octet) => n * 256 + Number(octet),0);
const mask = p => [24,16,8,0].map(n => (0xffffffff << (32 - Number(p))) >>> n & 255).join('.');
function prefix(v) {
  if (typeof v === 'number' && Number.isInteger(v)) v = String(v);
  if (numeric(v,32)) return v;
  if (ip(v)) for (let p = 1; p <= 32; p++) if (mask(p) === v) return String(p);
  return '';
}
function range(addr,p) {
  const size = 2 ** (32 - Number(p));
  const start = Math.floor(integer(addr) / size) * size;
  return [start,start + size - 1];
}
function localRanges(net,interfaces) {
  const found = new Set();
  function add(address,p) {
    if (!ip(address) || !prefix(p) || prefix(p) === '0') unsupported();
    found.add(range(address,prefix(p)).join(':'));
  }
  for (const [id,item] of Object.entries(net)) {
    if (id === 'wan' || item?.['.type'] !== 'interface') continue;
    for (const entry of [].concat(item.ipaddr ?? [])) {
      if (typeof entry !== 'string' || entry.split('/').length > 2) unsupported();
      const [addr,p] = entry.split('/');
      if (p != null && item.netmask != null && prefix(p) !== prefix(item.netmask)) unsupported();
      add(addr,p ?? item.netmask);
    }
  }
  for (const iface of interfaces) {
    if (!record(iface) || typeof iface.interface !== 'string') unsupported();
    if (iface.interface === 'wan') continue;
    for (const addresses of [iface['ipv4-address'],iface.inactive?.['ipv4-address']]) {
      if (addresses != null && !Array.isArray(addresses)) unsupported();
      for (const addr of list(addresses)) add(addr?.address,addr?.mask);
    }
    if (list(iface.route).some(default4)) unsupported();
  }
  return Array.from(found).sort().map(pair => pair.split(':').map(Number));
}
function validateStatic(address,p,gateway,others,external) {
  check(host(address),'Enter a usable WAN IPv4 address.');
  check(p && Number(p) >= 1 && Number(p) <= 30,'Enter a prefix between 1 and 30 or a contiguous subnet mask.');
  const [start,end] = range(address,p);
  const fits = v => host(v) && integer(v) > start && integer(v) < end;
  check(fits(address),'The WAN address cannot be the network or broadcast address.');
  check(!others.some(([a,b]) => start <= b && end >= a),
    'The WAN subnet overlaps another interface. Choose a separate subnet.');
  check(fits(gateway) && gateway !== address,external ? manual :
    'Enter a different, usable gateway on the same WAN subnet.');
}
function validateDns(servers) {
  check(Array.isArray(servers) && servers.length >= 1 && servers.length <= 3 &&
    Array.from(servers).every(host) && new Set(servers).size === servers.length,
    'Enter one to three different IPv4 DNS server addresses.');
}
function default4(r) {
  return r?.target === '0.0.0.0' && Number(r.mask) === 0 && (!r.table || r.table === 'main' || r.table === 254);
}
function explicitGateway(net) {
  let gateway = '';
  for (const route of Object.values(net)) {
    if (route?.['.type'] !== 'route' || route.disabled === '1') continue;
    const isDefault = ['default','0.0.0.0/0','0.0.0.0'].includes(route.target) &&
      (!route.netmask || ['0','0.0.0.0'].includes(route.netmask));
    if (route.interface !== 'wan') {
      if (isDefault) unsupported();
      continue;
    }
    if (!isDefault || !host(route.gateway) || gateway ||
        Object.keys(route).some(k => !k.startsWith('.') && !['interface','target','gateway','netmask','disabled'].includes(k)))
      unsupported();
    gateway = route.gateway;
  }
  return gateway;
}
const editable = ['proto','device','ipaddr','netmask','gateway','metric','dns','peerdns','username','password'];
const passThrough = ['mtu','ipv6','auto','disabled','defaultroute'];
function parse(values,interfaces) {
  const net = values?.network;
  const w = record(net) && Object.hasOwn(net,'wan') && record(net.wan) ? net.wan : {};
  const live = list(interfaces).filter(i => i?.interface === 'wan');
  const state = live[0], addr = list(state?.['ipv4-address'])[0];
  const routes = list(state?.route).filter(default4);
  const currentDns = list(state?.['dns-server']).filter(host);
  const s = {
    supported:false, reason:advanced,
    proto:typeof w.proto === 'string' && Object.hasOwn(modes,w.proto) ? w.proto : '',
    device:name(w.device) ? w.device : '', up:typeof state?.up === 'boolean' ? state.up : null,
    address:'', prefix:'', gateway:'', dnsMode:'auto', dns:[], metric:'0',
    username:'', password:'', hasUsername:false, hasPassword:false,
    currentAddress:host(addr?.address) ? addr.address : '', currentPrefix:prefix(addr?.mask),
    currentGateway:host(routes[0]?.nexthop) ? routes[0].nexthop : '',
    currentDns, manualGateway:'', revision:''
  };
  try {
    if (!record(net) || w['.type'] !== 'interface' || (w['.name'] != null && w['.name'] !== 'wan') ||
        w['.anonymous'] || !s.proto || !s.device || !Array.isArray(interfaces) ||
        live.length > 1 || routes.length > 1 || state?.dynamic === true ||
        (state?.proto && state.proto !== s.proto) || (state?.device && state.device !== s.device)) unsupported();
    if (Object.keys(w).some(k => !k.startsWith('.') && !editable.includes(k) && !passThrough.includes(k))) unsupported();
    if (w.auto != null && w.auto !== '1' || w.disabled != null && w.disabled !== '0' ||
        w.defaultroute != null && w.defaultroute !== '1' ||
        w.ipv6 != null && !['auto','0','1'].includes(w.ipv6) ||
        w.mtu != null && (!numeric(w.mtu,65535) || Number(w.mtu) < 576)) unsupported();
    for (const [id,item] of Object.entries(net)) {
      if (id === 'wan') continue;
      if (item?.['.type'] === 'device' && item.type === 'bridge' &&
          (item.name === s.device || [].concat(item.ports ?? []).includes(s.device))) unsupported();
      if (item?.['.type'] === 'interface' && item.device === s.device && item.proto !== 'dhcpv6') unsupported();
    }
    const others = localRanges(net,interfaces);
    s.manualGateway = explicitGateway(net);
    if (s.manualGateway && (s.proto === 'pppoe' || w.gateway != null ||
        s.currentGateway && s.currentGateway !== s.manualGateway)) unsupported();
    if (s.proto === 'static') {
      if (typeof w.ipaddr !== 'string' || w.ipaddr.split('/').length > 2) unsupported();
      const [address,bits] = w.ipaddr.split('/');
      if (bits !== undefined && w.netmask != null) unsupported();
      const p = prefix(bits ?? w.netmask), gateway = s.manualGateway || w.gateway;
      validateStatic(address,p,gateway,others,!!s.manualGateway);
      s.address = address; s.prefix = p; s.gateway = gateway;
    } else if (w.ipaddr != null || w.netmask != null || w.gateway != null) unsupported();
    if (s.proto === 'pppoe') {
      if (['username','password'].some(k => w[k] != null && typeof w[k] !== 'string')) unsupported();
      s.hasUsername = !!w.username;
      s.hasPassword = !!w.password;
    } else if (w.username != null || w.password != null) unsupported();
    if (w.metric != null && !numeric(w.metric,65535)) unsupported();
    s.metric = w.metric ?? '0';
    if (w.peerdns != null && !['0','1'].includes(w.peerdns)) unsupported();
    if (w.dns != null) {
      const servers = typeof w.dns === 'string' ? w.dns.trim().split(/\s+/) : w.dns;
      validateDns(servers);
      if (s.proto !== 'static' && w.peerdns !== '0') unsupported();
      s.dnsMode = 'custom'; s.dns = servers.slice();
    } else if (w.peerdns === '0') unsupported();
    // The token is a projection, not a hash of secrets. Ignore volatile counters and lease times.
    const shape = {other:others, cidr:w.ipaddr?.includes('/') ?? false,
      mask:w.netmask ?? null, peer:w.peerdns ?? null, metric:w.metric ?? null,
      format:typeof w.dns, preserved:passThrough.map(k => w[k] ?? null)};
    s.supported = true; s.reason = '';
    s.revision = JSON.stringify([s,shape]);
  } catch (_) {
    s.supported = false;
    s.reason = w['.type'] === 'interface' ? advanced : 'There is no editable wan interface. Open LuCI Interfaces.';
  }
  return s;
}
function plan(s,draft) {
  check(record(s) && s.supported === true,advanced);
  check(record(draft) && typeof s.revision === 'string' && s.revision && draft.revision === s.revision,stale);
  let shape;
  try {
    const [base,details] = JSON.parse(s.revision);
    if (Object.keys(base).some(k => k !== 'revision' && JSON.stringify(s[k]) !== JSON.stringify(base[k]))) unsupported();
    shape = details;
  } catch (_) { throw new Error(stale); }
  const d = {...s,...draft}, values = {}, rows = [];
  const row = (label,before,after) => rows.push({label,before,after});
  check(typeof d.proto === 'string' && Object.hasOwn(modes,d.proto),'Choose a supported WAN connection type.');
  check(d.device === s.device && d.manualGateway === s.manualGateway,advanced);
  const switching = d.proto !== s.proto;
  if (switching) {
    check(!s.manualGateway || d.proto !== 'pppoe',manual);
    values.proto = d.proto;
    row('Connection type',modes[s.proto],modes[d.proto]);
  }
  if (d.proto === 'static') {
    check(!s.manualGateway || !d.gateway || d.gateway === s.manualGateway,manual);
    const gateway = s.manualGateway || d.gateway;
    const p = prefix(d.prefix);
    validateStatic(d.address,p,gateway,shape.other,!!s.manualGateway);
    if (d.address !== s.address || p !== s.prefix) {
      if (switching || shape.cidr) values.ipaddr = d.address + '/' + p;
      else {
        if (d.address !== s.address) values.ipaddr = d.address;
        if (p !== s.prefix) values.netmask = mask(p);
      }
      row('WAN address',s.address ? s.address + '/' + s.prefix : 'Automatic',d.address + '/' + p);
    }
    if (!s.manualGateway && gateway !== s.gateway) {
      values.gateway = gateway;
      row('Gateway',s.gateway || 'Automatic',gateway);
    }
  } else if (s.proto === 'static') {
    values.ipaddr = '';
    if (!shape.cidr) values.netmask = '';
    if (!s.manualGateway) values.gateway = '';
    row('WAN address',s.address + '/' + s.prefix,'Automatic');
    if (!s.manualGateway) row('Gateway',s.gateway,'Automatic');
  }
  for (const key of ['username','password']) {
    const present = key === 'username' ? s.hasUsername : s.hasPassword;
    const label = key === 'username' ? 'PPPoE username' : 'PPPoE password';
    if (d.proto === 'pppoe') {
      const v = d[key];
      check(typeof v === 'string' && (v === '' ? present :
        v.trim().length && !/[\x00-\x1f\x7f]/.test(v) && new TextEncoder().encode(v).length <= 128),
        'Enter a valid ' + label + ' of up to 128 bytes.');
      if (v !== '') {
        values[key] = v;
        row(label,present ? 'Saved' : 'Not set',present ? 'Replace' : 'Set');
      }
    } else if (s.proto === 'pppoe' && present) {
      values[key] = '';
      row(label,'Saved','Remove');
    }
  }
  check(d.dnsMode === 'custom' || d.dnsMode === 'auto','Choose a DNS source.');
  const custom = d.dnsMode === 'custom';
  if (custom) validateDns(d.dns);
  const servers = custom ? d.dns : [];
  if (d.dnsMode !== s.dnsMode || servers.join(',') !== s.dns.join(',')) {
    values.dns = custom ? servers.slice() : '';
    const automatic = proto => proto === 'static' ? 'No servers configured' : 'Automatic';
    row('DNS servers',s.dns.join(', ') || automatic(s.proto),servers.join(', ') || automatic(d.proto));
  }
  if (custom && d.proto !== 'static' && shape.peer !== '0') values.peerdns = '0';
  if (!custom && shape.peer === '0') values.peerdns = '';
  check(numeric(d.metric,65535),'Enter a whole-number route metric between 0 and 65535.');
  if (d.metric !== s.metric) {
    values.metric = d.metric;
    row('Route metric',s.metric,d.metric);
  }
  check(rows.length > 0,'No WAN settings have changed.');
  return {rows,writes:[{config:'network',id:'wan',values}]};
}
return baseclass.extend({parse,plan});
