// Shared by the privileged router example and the gateway. No browser or credentials.
export const bands = ['2.4GHz', '5GHz', '6GHz'];
export const validName = value => typeof value === 'string' && /^[\p{L}\p{N}.-]+$/u.test(value) &&
  Buffer.byteLength(value) <= 15;
function requireValue(ok, error = 'invalid_gateway_response') {
  if (!ok) throw new Error(error);
}
export function radios(input) {
  const invalid = 'invalid_radios';
  requireValue(Array.isArray(input) && input.length >= 1 && input.length <= 3, invalid);
  const seen = new Set();
  return input.map(item => {
    const { band, bssid } = item ?? {};
    requireValue(bands.includes(band) && typeof bssid === 'string' && Object.keys(item).length === 2 &&
      /^[A-F0-9][02468ACE](:[A-F0-9]{2}){5}$/.test(bssid) && bssid !== '00:00:00:00:00:00' &&
      !seen.has(band) && !seen.has(bssid), invalid);
    seen.add(band);
    seen.add(bssid);
    return { band, bssid };
  }).sort((a,b) => bands.indexOf(a.band) - bands.indexOf(b.band));
}
export const compatible = selected => new Set(selected.map(r=>r.bssid.split(':')[4])).size === 1;

// The gateway knows the final hosted selection. The router independently checks
// the result against the interfaces it actually offered to the hosted wizard.
export function radioResult(raw, allowed, expected) {
  const { success, mode, networks, access, pricing, price, currency } = raw ?? {};
  const single = mode === 'single';
  const paid = pricing === 'Paid';
  requireValue(success === true && (single || mode === 'separate') && Array.isArray(networks) &&
    (single ? networks.length === 1 : networks.length >= 2 && networks.length <= 3) &&
    ['Public','Private'].includes(access) && (paid || pricing === 'Free') &&
    Number.isFinite(price) && (paid ? price > 0 : price === 0) &&
    typeof currency === 'string' && /^[A-Z]{3}$/.test(currency));
  if (expected) requireValue(mode === expected.mode && access === expected.access && pricing === expected.pricing);
  const ids = new Set(), names = new Set(), passwords = new Set();
  const result = networks.map(item => {
    const {hotspotId,ssid,password} = item ?? {};
    requireValue(typeof hotspotId === 'string' && /^(?!00000000-0000-0000-0000-000000000000$)[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(hotspotId) &&
      typeof ssid === 'string' && (paid ? /-[A-Z2-9]{7}@simplify$/ : /-[A-Z2-9]{7}@Simplify$/).test(ssid) &&
      validName(ssid.slice(0,-17)) && typeof password === 'string' && /^[ -~]{8,63}$/.test(password));
    const prefix = ssid.slice(0,-17);
    requireValue(!ids.has(hotspotId) && !names.has(prefix.toLowerCase()) && !passwords.has(password));
    ids.add(hotspotId); names.add(prefix.toLowerCase()); passwords.add(password);
    const group = radios(item.radios);
    requireValue(single ? compatible(group) : group.length === 1);
    for (const {band,bssid} of group) {
      const offered = allowed.find(r=>r.band === band && r.bssid === bssid);
      requireValue(offered && (!expected || prefix === offered.wifiName));
    }
    return { hotspotId, ssid, password, radios:group };
  });
  const mapped = radios(result.flatMap(n=>n.radios));
  if (expected) requireValue(mapped.length === allowed.length);
  return { success, mode, networks:result, access, pricing, price, currency };
}
