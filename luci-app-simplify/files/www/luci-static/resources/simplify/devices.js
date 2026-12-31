'use strict';
'require baseclass';
'require rpc';

// Read-only station inventory. Avoid UCI wireless credentials and host hints
// that combine static entries, leases and neighbours without freshness.
const networks = rpc.declare({ object: 'network.interface', method: 'dump', reject: true });
const wifiDevices = rpc.declare({ object: 'iwinfo', method: 'devices', reject: true });
const wifiInfo = rpc.declare({ object: 'iwinfo', method: 'info', params: ['device'], reject: true });
const stations = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: ['device'], reject: true });
const leases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', reject: true });
const neighbors = rpc.declare({ object: 'file', method: 'exec', params: ['command', 'params'], reject: true });

const list = val => Array.isArray(val) ? val : [];
const string = val => typeof val === 'string' && val.length > 0 ? val : null;
const count = val => Number.isSafeInteger(val) && val >= 0 ? val : null;
const unique = vals => [...new Set(vals.filter(string))];
const priority = { associated: 0, reachable: 1, cached: 2, lease: 3 };

function macAddress(value) {
  const mac = string(value)?.toUpperCase();
  if (!mac || !/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)
      || mac === '00:00:00:00:00:00' || (parseInt(mac.slice(0,2),16) & 1)) return null;
  return mac;
}

function band(frequency) {
  if (frequency >= 2400 && frequency < 2500) return '2.4 GHz';
  if (frequency >= 4900 && frequency < 5925) return '5 GHz';
  if (frequency >= 5925 && frequency <= 7125) return '6 GHz';
  if (frequency >= 57000 && frequency <= 71000) return '60 GHz';
  return null;
}

// Only retain kernel neighbours on reported local networks. Exclude all
// devices shared with a WAN, even if a second logical name looks local.
function classify(dump) {
  const local = new Map(), excluded = new Set(['lo']);
  for (const net of list(dump?.interface)) {
    const name = string(net?.interface);
    if (!name) continue;
    const links = unique([net.l3_device,net.device]);
    const hasDefault = [...list(net.route),...list(net.inactive?.route)].some(r =>
      r?.mask === 0 && (r.target === '0.0.0.0' || r.target === '::'));
    if (hasDefault || /^(?:loopback|w?wan|uplink|internet|cellular|lte|modem)/i.test(name)
        || /^(?:wan|internet|uplink)$/i.test(net.data?.zone || '')
        || links.some(link => /^w?wan/i.test(link))) {
      excluded.add(name);
      links.forEach(link => excluded.add(link));
    } else if (net.up === true && (net.proto === 'static' ||
        /^(?:lan|guest|iot|home|local|management|mgmt)/i.test(name))) {
      const device = string(net.l3_device) || string(net.device);
      if (device) local.set(device,name);
    }
  }
  for (const [device,name] of local)
    if (excluded.has(device) || excluded.has(name)) local.delete(device);
  return {local,excluded};
}

function parseNeighbors(output, local, get) {
  for (const line of output.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    const ip = fields[0], device = fields[2];
    if (!local.has(device) || fields[1] !== 'dev' || !/^[0-9a-f:.]+$/i.test(ip)) continue;
    const i = fields.indexOf('lladdr');
    if (i < 3) continue;
    const mac = macAddress(fields[i+1]);
    const state = fields.find(v => /^(REACHABLE|STALE|DELAY|PROBE|PERMANENT|NOARP)$/.test(v));
    if (!mac || !state || fields.includes('FAILED') || fields.includes('INCOMPLETE')) continue;
    const row = get(mac);
    if (!row.neighbors.some(n => n.ip === ip && n.device === device))
      row.neighbors.push({ip,device,interface:local.get(device),state});
  }
}

function parseLeases(data, excluded, get) {
  for (const family of [4,6]) {
    for (const lease of list(data?.[family === 4 ? 'dhcp_leases' : 'dhcp6_leases'])) {
      if (!lease || excluded.has(lease.interface)) continue;
      const ips = family === 4 ? unique([lease.ipaddr]) :
        unique([lease.ip6addr, ...list(lease.ip6addrs).map(s => string(s)?.split('/')[0])]);
      if (!ips.length) continue;
      const mac = macAddress(lease.macaddr);
      // An address without a MAC cannot prove identity. Do not attach it
      // to a station simply because the same IP appeared in another source.
      const row = get(mac || 'lease:' + family + ':' + (string(lease.interface) || '') + ':' + ips[0], mac);
      const expires = lease.expires === false ? false : count(lease.expires);
      const name = string(lease.hostname);
      if (name && name !== '*' && expires !== 0 && !row.name) row.name = name;
      if (!row.leases.some(l => l.family === family && l.ips.join() === ips.join()))
        row.leases.push({family,ips,expires,interface:string(lease.interface)});
    }
  }
}

function summarize(row) {
  const {associations, neighbors, leases} = row;
  neighbors.sort((a,b) => Number(b.state === 'REACHABLE') - Number(a.state === 'REACHABLE'));
  const station = associations[0], neighbor = neighbors[0];
  const status = station ? 'associated' : neighbor?.state === 'REACHABLE'
    ? 'reachable' : neighbor ? 'cached' : 'lease';
  const ips = unique([...neighbors.map(n => n.ip),...leases.filter(l => l.expires !== 0).flatMap(l => l.ips)]);
  return {
    ...row, status, ips, ip: ips[0] || null,
    device: station?.device ?? neighbor?.device ?? null,
    interface: neighbor?.interface ?? leases[0]?.interface ?? null,
    ssid: station?.ssid ?? null, band: station?.band ?? null, signal: station?.signal ?? null,
    connectedSeconds: station?.connectedSeconds ?? null,
    rxBytes: station?.rxBytes ?? null, txBytes: station?.txBytes ?? null
  };
}

return baseclass.extend({
  async read() {
    const warnings = new Set(), records = new Map();
    function get(id,mac=id) {
      if (!records.has(id))
        records.set(id,{id,mac,name:null,associations:[],neighbors:[],leases:[]});
      return records.get(id);
    }
    async function read(label,call,...args) {
      try {
        const result = await call(...args);
        if (result && typeof result === 'object' && !Array.isArray(result)) return result;
      } catch (_) { /* omit RPC error text */ }
      warnings.add(label);
      return null;
    }
    const [dump, cache, dhcp, iw] = await Promise.all([
      read('network.interface.dump', networks),
      read('ip neigh show', neighbors, '/sbin/ip', ['neigh','show']),
      read('luci-rpc.getDHCPLeases', leases),
      read('iwinfo.devices', wifiDevices)
    ]);
    const {local,excluded} = classify(dump);
    if (!Array.isArray(dump?.interface)) warnings.add('network.interface.dump');
    if (cache?.code !== 0) warnings.add('ip neigh show');
    else if (local.size) parseNeighbors(string(cache.stdout) || '', local, get);
    if (!Array.isArray(dhcp?.dhcp_leases) && !Array.isArray(dhcp?.dhcp6_leases))
      warnings.add('luci-rpc.getDHCPLeases');
    parseLeases(dhcp,excluded,get);

    if (!Array.isArray(iw?.devices)) warnings.add('iwinfo.devices');
    const radios = unique(list(iw?.devices)).filter(dev => !excluded.has(dev)).sort();
    const aps = await Promise.all(radios.map(async device => {
      const info = await read('iwinfo.info',wifiInfo,device);
      if (info?.mode !== 'Master' && info?.mode !== 'AP') return null;
      const assoc = await read('iwinfo.assoclist',stations,device);
      if (!Array.isArray(assoc?.results)) warnings.add('iwinfo.assoclist');
      return {device,info,rows:list(assoc?.results)};
    }));
    for (const ap of aps.filter(Boolean)) {
      for (const item of ap.rows) {
        const mac = macAddress(item?.mac);
        if (!mac) continue;
        const row = get(mac);
        if (row.associations.some(a => a.device === ap.device)) continue;
        row.associations.push({
          device:ap.device,ssid:string(ap.info.ssid),band:band(ap.info.frequency),
          signal:Number.isInteger(item.signal) && item.signal < 0 && item.signal >= -127 ? item.signal : null,
          connectedSeconds:count(item.connected_time),inactiveMs:count(item.inactive),
          rxBytes:count(item.rx?.bytes),txBytes:count(item.tx?.bytes)
        });
      }
    }
    if (warnings.has('iwinfo.devices') && warnings.has('luci-rpc.getDHCPLeases') &&
        (warnings.has('ip neigh show') || warnings.has('network.interface.dump')))
      throw new Error('Device status unavailable. Check the LuCI session and device permissions.');
    const devices = Array.from(records.values(),summarize).sort((a,b) =>
      priority[a.status] - priority[b.status] || a.id.localeCompare(b.id));
    return {timestamp:Date.now(),warnings:[...warnings].sort(),devices};
  }
});
