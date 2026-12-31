'use strict';
'require baseclass';

// Pure planner. Never copy complete UCI sections or RPC messages into a snapshot.
const MAX = 2 ** 32;
const unsupported = 'Manage this LAN configuration in LuCI to preserve its advanced settings.';
const obj = v => v && typeof v === 'object' && !Array.isArray(v);
const arr = v => Array.isArray(v) ? v : v == null ? [] : [v];
const off = v => ['0','no','off','false','disabled'].includes(v);
const on = v => ['1','yes','on','true','enabled'].includes(v);
class LanError extends Error {}
function fail(message=unsupported) { throw new LanError(message); }

function ipv4(value,label='IPv4 address') {
  const parts = typeof value === 'string' ? value.split('.') : [];
  if (parts.length !== 4 || parts.some(p => !/^(0|[1-9]\d{0,2})$/.test(p) || +p > 255))
    fail('Enter a valid '+label+' without spaces or leading zeroes.');
  return parts.reduce((n,p) => n * 256 + Number(p),0);
}
function display(n) {
  return [24,16,8,0].map(shift => (n >>> shift) & 255).join('.');
}
function bits(mask) {
  if (typeof mask === 'string' && mask.includes('.')) {
    const width = 32 - Math.log2(MAX - ipv4(mask,'subnet mask'));
    if (Number.isInteger(width)) return width;
  } else if (/^(?:[0-9]|[12][0-9]|3[0-2])$/.test(String(mask))) return Number(mask);
  fail('Enter a contiguous subnet mask.');
}
function subnet(ip,mask) {
  const address = ipv4(ip,'router address'), prefix = bits(mask);
  const size = 2 ** (32-prefix);
  const first = Math.floor(address / size) * size;
  return {address,prefix,first,last:first+size-1,size};
}
function host(ip,b) { return b.first < ip && ip < b.last; }
function local(b) {
  return (b.first >= 0x0a000000 && b.last <= 0x0affffff) ||
    (b.first >= 0xac100000 && b.last <= 0xac1fffff) ||
    (b.first >= 0xc0a80000 && b.last <= 0xc0a8ffff);
}
function parts(raw,mask) {
  if (typeof raw !== 'string') fail();
  const [ip,p,...extra] = raw.split('/');
  if (extra.length || (p != null && mask != null && bits(mask) !== bits(p))) fail();
  return subnet(ip,p ?? mask);
}
function projected(b,start,end) {
  if (b.prefix < 8 || b.prefix > 30 || !host(b.address,b))
    fail('Choose a usable router address with a mask from /8 to /30. Avoid the network and broadcast addresses.');
  if (!host(start,b) || !host(end,b) || start > end)
    fail('Choose a start and end in this subnet, excluding its network and broadcast addresses.');
  if (start <= b.address && b.address <= end)
    fail('The DHCP pool cannot include the router address.');
  const ip=display(b.address);
  return {ip, prefix:b.prefix, cidr:ip+'/'+b.prefix, mask:display(MAX-b.size),
    network:display(b.first), broadcast:display(b.last), start:display(start), end:display(end)};
}
function leaseTime(value) {
  if (value === 'infinite') return value;
  const match=typeof value === 'string' && /^([1-9]\d{0,7})([smhd]?)$/.exec(value);
  const seconds=match && Number(match[1])*({s:1,m:60,h:3600,d:86400}[match[2]] || 1);
  if (!seconds || seconds<120 || seconds>31536000)
    fail('Use 2 minutes to 365 days, such as 30m, 12h or 7d, or enter infinite.');
  return value;
}

function guards(network,interfaces) {
  if (!Array.isArray(interfaces)) fail('Refresh the router status to check other network addresses.');
  const pairs = new Set();
  function add(block) { pairs.add(display(block.first)+'/'+block.prefix); }
  for (const [id,net] of Object.entries(network)) {
    if (id === 'lan' || net?.['.type'] !== 'interface') continue;
    for (const value of arr(net.ipaddr)) add(parts(value,net.netmask));
  }
  for (const link of interfaces) {
    if (link?.interface === 'lan') continue;
    for (const address of [...arr(link?.['ipv4-address']), ...arr(link?.inactive?.['ipv4-address'])])
      add(subnet(address.address,address.mask));
  }
  return [...pairs].sort();
}
function staticHosts(dhcp) {
  const rows=[];
  for (const section of Object.values(dhcp)) {
    if (section?.['.type'] !== 'host') continue;
    for (const address of arr(section.ip)) {
      if (!address || address==='ignore') continue;
      const ip=display(ipv4(address,'reserved IP address'));
      const mac=arr(section.mac).filter(m=>typeof m==='string' && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(m))
        .map(m=>m.toUpperCase()).sort().join(', ')||null;
      const name=typeof section.name==='string' && /^[a-z\d_][a-z\d._-]{0,252}$/i.test(section.name) ? section.name : null;
      rows.push({ip,mac,name});
    }
  }
  return rows.sort((a,b)=>a.ip.localeCompare(b.ip));
}

function parse(values,interfaces) {
  const s={supported:false,reason:unsupported,revision:null,ip:null,prefix:null,cidr:null,
    mask:null,network:null,broadcast:null,start:null,end:null,enabled:null,lease:null,reservations:[]};
  try {
    const {network,dhcp}=values || {}, net=network?.lan, pool=dhcp?.lan;
    if (!obj(network)||!obj(dhcp)||net?.['.type']!=='interface'||net.proto!=='static'||
        pool?.['.type']!=='dhcp'||pool.interface!=='lan'||net['.anonymous']||pool['.anonymous']||
        (net['.name'] && net['.name']!=='lan')||(pool['.name'] && pool['.name']!=='lan')) fail();
    const addresses=arr(net.ipaddr);
    if (addresses.length!==1) fail('This LAN needs exactly one static IPv4 address. Manage aliases in LuCI.');
    const b=parts(addresses[0],net.netmask);
    const offset=pool.start ?? '100', limit=pool.limit ?? '150';
    if (![offset,limit].every(v=>/^[1-9]\d{0,7}$/.test(String(v)))) fail();
    const start=b.first+Number(offset);
    Object.assign(s,projected(b,start,start+Number(limit)-1));
    s.lease=leaseTime(pool.leasetime ?? '12h');
    s.enabled=!on(pool.ignore) && pool.dhcpv4!=='disabled';
    s.isList=Array.isArray(net.ipaddr);
    s.inlineMask=addresses[0].includes('/');
    s.separateMask=net.netmask!=null;
    s.reservations=staticHosts(dhcp);
    s.otherSubnets=guards(network,interfaces);
    if ((pool.ignore!=null && !off(pool.ignore)) ||
        !['server','disabled',undefined].includes(pool.dhcpv4) ||
        off(pool.dynamicdhcpv4 ?? pool.dynamicdhcp) || pool.netmask || pool.instance || pool.tag ||
        pool.dhcp_option || pool.dhcp_option_force || pool.options || net.broadcast || net.gateway ||
        on(net.disabled) || off(net.auto) ||
        Object.entries(dhcp).some(([id,sec]) => (id!=='lan' && sec?.['.type']==='dhcp' && sec.interface==='lan') ||
          (sec?.['.type']==='odhcpd' && on(sec.maindhcp)))) fail();
    if (s.reservations.some(r=>r.ip===s.ip)) fail('A DHCP reservation already uses the router address. Resolve it in LuCI.');
    s.supported=true;
    s.reason='';
    // Only sanitized fields take part in this revision, never complete UCI values.
    s.revision=JSON.stringify([s,pool.start??null,pool.limit??null,pool.leasetime??null,
      pool.dhcpv4??null,pool.ignore??null,net.device??null,net.netmask??null]);
  } catch (error) {
    s.reason=error instanceof LanError ? error.message : unsupported;
  }
  return s;
}
function resolve(snapshot,draft) {
  if (!snapshot?.supported || !obj(draft)) fail();
  const ip=draft.ip===undefined?snapshot.ip:draft.ip;
  const mask=draft.mask===undefined?snapshot.mask:draft.mask;
  if (typeof ip!=='string' || typeof mask!=='string' || !mask.includes('.'))
    fail('Use a dotted IPv4 address and subnet mask.');
  const b=subnet(ip,mask);
  if ((ip!==snapshot.ip || mask!==snapshot.mask) && !local(b))
    fail('Use a private subnet in 10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16.');
  if (snapshot.otherSubnets.some(key => {
    const other=parts(key);
    return b.first<=other.last && other.first<=b.last;
  })) fail('This subnet overlaps another router interface. Choose a different network.');
  const base=ipv4(snapshot.network);
  const shift=b.first-base;
  const start=draft.start===undefined ? ipv4(snapshot.start)+shift : ipv4(draft.start,'DHCP start address');
  const end=draft.end===undefined ? ipv4(snapshot.end)+shift : ipv4(draft.end,'DHCP end address');
  const target=projected(b,start,end);
  for (const r of snapshot.reservations) {
    const addr=ipv4(r.ip);
    const wasLocal=base<addr && addr<ipv4(snapshot.broadcast);
    if (addr===b.address) fail('A DHCP reservation already uses this router address.');
    if ((wasLocal && !host(addr,b)) || (!wasLocal && addr>=b.first && addr<=b.last))
      fail('This subnet change would move a DHCP reservation. Update the reservation in LuCI first.');
    if (start<=addr && addr<=end && (addr<ipv4(snapshot.start)||addr>ipv4(snapshot.end)))
      fail('The new pool would include a reserved address. Choose a smaller range.');
  }
  return target;
}
function preview(s,draft={}) {
  return resolve(s,{ip:draft.ip,mask:draft.mask});
}
function plan(s,draft) {
  const next=resolve(s,draft);
  const enabled=draft.enabled===undefined?s.enabled:draft.enabled;
  if (typeof enabled!=='boolean') fail('Choose whether DHCPv4 is enabled.');
  const lease=leaseTime(draft.lease===undefined?s.lease:draft.lease);
  const rows=[],writes=[],net={},pool={};
  function change(label,before,after) {
    if (before!==after) rows.push({label,before,after});
  }
  change('Router address',s.ip,next.ip);
  change('Subnet mask',s.mask,next.mask);
  change('DHCPv4 server',s.enabled?'On':'Off',enabled?'On':'Off');
  change('Pool start',s.start,next.start);
  change('Pool end',s.end,next.end);
  change('Lease time',s.lease,lease);
  if (s.ip!==next.ip || (s.inlineMask && s.mask!==next.mask)) {
    const value=s.inlineMask?next.cidr:next.ip;
    net.ipaddr=s.isList?[value]:value;
  }
  if (s.separateMask && s.mask!==next.mask) net.netmask=next.mask;
  if (s.enabled!==enabled) pool.dhcpv4=enabled?'server':'disabled';
  const offset=ipv4(next.start)-ipv4(next.network),limit=ipv4(next.end)-ipv4(next.start)+1;
  if (offset!==ipv4(s.start)-ipv4(s.network)) pool.start=String(offset);
  if (limit!==ipv4(s.end)-ipv4(s.start)+1) pool.limit=String(limit);
  if (lease!==s.lease) pool.leasetime=lease;
  if (Object.keys(net).length) writes.push({config:'network',id:'lan',values:net});
  if (Object.keys(pool).length) writes.push({config:'dhcp',id:'lan',values:pool});
  return {rows,writes};
}
return baseclass.extend({parse,preview,plan});
