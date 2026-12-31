'use strict';
'require baseclass';
'require rpc';

// Do not load UCI wireless or netifd wireless status. They can include credentials.
// Read only runtime telemetry and project it onto an explicit set of public fields.
const boardInfo = rpc.declare({ object: 'system', method: 'board', reject: true });
const systemInfo = rpc.declare({ object: 'system', method: 'info', reject: true });
const interfaces = rpc.declare({ object: 'network.interface', method: 'dump', reject: true });
const devices = rpc.declare({ object: 'network.device', method: 'status', reject: true });
const wireless = rpc.declare({ object: 'iwinfo', method: 'devices', reject: true });
const radioInfo = rpc.declare({ object: 'iwinfo', method: 'info', params: ['device'], reject: true });
const assocList = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: ['device'], reject: true });
const dhcpLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', reject: true });

const list = v => Array.isArray(v) ? v : [];
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = v => typeof v === 'string' && v.length ? v : null;
const number = v => Number.isFinite(v) && v >= 0 ? v : null;
const bool = v => typeof v === 'boolean' ? v : null;
const strings = a => [...new Set(a.filter(string))];
const addressList = a => strings(list(a).map(entry => entry?.address));

function band(mhz) {
  if (mhz >= 2400 && mhz < 2500) return '2.4 GHz';
  if (mhz >= 4900 && mhz < 5925) return '5 GHz';
  if (mhz >= 5925 && mhz <= 7125) return '6 GHz';
  if (mhz >= 57000 && mhz <= 71000) return '60 GHz';
  return null;
}

function uplinks(dump, links) {
  const result = [];
  for (const entry of list(dump?.interface)) {
    const name = string(entry?.interface);
    if (!name) continue;
    // Match LuCI's main-table default routes. Retain conventional down interfaces
    // for diagnostics even when their routes disappeared.
    const route = target => list(entry.route).some(r =>
      r?.mask === 0 && r.target === target && !r.table);
    const default4 = route('0.0.0.0'), default6 = route('::');
    if (!default4 && !default6 && !/^w?wan(?:[0-9]+|_[46])?$/.test(name)) continue;
    const device = string(entry.l3_device) || string(entry.device);
    const link = device && Object.hasOwn(links, device) ? links[device] : null;
    const stats = link?.statistics;
    result.push({
      name, device, proto: string(entry.proto), up: bool(entry.up),
      uptime: number(entry.uptime), default4, default6, metric: number(entry.metric),
      ipv4: addressList(entry['ipv4-address']),
      ipv6: addressList(entry['ipv6-address']),
      dns: strings(list(entry['dns-server'])),
      carrier: bool(link?.carrier),
      rxBytes: number(stats?.rx_bytes), txBytes: number(stats?.tx_bytes)
    });
  }
  return result.sort((a,b) => Number(b.default4 || b.default6) - Number(a.default4 || a.default6)
    || (a.metric ?? Infinity) - (b.metric ?? Infinity) || a.name.localeCompare(b.name));
}

function leaseRows(data) {
  const rows = [];
  for (const family of [4,6]) {
    for (const item of list(data?.[family === 4 ? 'dhcp_leases' : 'dhcp6_leases'])) {
      if (!record(item)) continue;
      const ips = family === 4 ? strings([item.ipaddr])
        : strings([item.ip6addr, ...list(item.ip6addrs).map(v => string(v)?.split('/')[0])]);
      if (!ips.length) continue;
      rows.push({ family, name: string(item.hostname), mac: string(item.macaddr),
        ip: ips[0], ips, expires: item.expires === false ? false : number(item.expires) });
    }
  }
  return rows;
}

function summarizeRadios(wifi) {
  const groups = new Map();
  for (const row of wifi) {
    if (!row.radio) continue;
    if (!groups.has(row.radio)) groups.set(row.radio, []);
    groups.get(row.radio).push(row);
  }
  return [...groups].map(([name, rows]) => {
    const single = key => {
      const values = [...new Set(rows.map(row => row[key]).filter(v => v !== null))];
      return values.length === 1 ? values[0] : null;
    };
    return { name, up: rows.some(row => row.up === true) ? true : single('up'),
      band: single('band'), channel: single('channel') };
  });
}

return baseclass.extend({
  async read() {
    const warnings = new Set();
    async function readObject(label, call, ...args) {
      try {
        const response = await call(...args);
        if (record(response)) return response;
      } catch (_) {
        // Avoid forwarding backend error text or raw responses to the UI.
      }
      warnings.add(label);
      return null;
    }

    const [board, info, dump, net, iw, dhcp] = await Promise.all([
      readObject('system.board', boardInfo),
      readObject('system.info', systemInfo),
      readObject('network.interface.dump', interfaces),
      readObject('network.device.status', devices),
      readObject('iwinfo.devices', wireless),
      readObject('luci-rpc.getDHCPLeases', dhcpLeases)
    ]);
    if (!board && !info && !dump && !net)
      throw new Error('Router status unavailable. Check the LuCI session and read permissions.');
    const timestamp = Date.now();
    const links = net || {};
    // iwinfo.devices gives names only. Skip known-down interfaces before
    // probing the operation mode, then ask for association counts on APs only.
    const names = strings(list(iw?.devices)).filter(name =>
      !Object.hasOwn(links, name) || links[name]?.up !== false);
    const wifi = (await Promise.all(names.map(async device => {
      const w = await readObject('iwinfo.info', radioInfo, device);
      const mode = string(w?.mode);
      if (mode !== 'Master' && mode !== 'AP') return null;
      const frequency = number(w?.frequency);
      const up = Object.hasOwn(links, device) ? bool(links[device]?.up) : null;
      const assoc = await readObject('iwinfo.assoclist', assocList, device);
      const clientCount = Array.isArray(assoc?.results) ? assoc.results.length : null;
      return { radio: string(w?.phy), device, ssid: string(w?.ssid), mode, up,
        frequency, band: band(frequency), channel: number(w?.channel), clientCount };
    }))).filter(Boolean);

    const mem = info?.memory;
    const total = number(mem?.total), free = number(mem?.free), available = number(mem?.available);
    const spare = available ?? free;
    const used = spare !== null && total !== null && spare <= total ? total - spare : null;
    const load = [0,1,2].map(i => {
      const raw = number(info?.load?.[i]);
      return raw === null ? null : raw / 65536;
    });

    return {
      timestamp, model: string(board?.model), board: string(board?.board_name),
      hostname: string(board?.hostname), kernel: string(board?.kernel),
      firmware: string(board?.release?.description) || string(board?.release?.version),
      uptime: number(info?.uptime), memory: { total, free, available, used }, load,
      wan: uplinks(dump,links), radios: summarizeRadios(wifi), wifi,
      leases: leaseRows(dhcp), modem: null, warnings: [...warnings].sort()
    };
  }
});
