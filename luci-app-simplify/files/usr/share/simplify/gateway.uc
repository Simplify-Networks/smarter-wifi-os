// Privileged OpenWrt transport. No runtime option, RPC argument or environment
// variable may turn on the outbound path in this release.
import * as uclient from 'uclient';
import * as loop from 'uloop';

export const LIVE_GATEWAY = false;
const base = 'https://register.simplify.network/os/v1/';
const ca = '/etc/ssl/certs/ca-certificates.crt';
const maxBytes = 16384;
const timeout = 15000;
let busy = false;

function exact(p, fields) {
    if (type(p) != 'object' || length(keys(p)) != length(fields)) return false;
    for (let field in fields) if (!exists(p, field)) return false;
    return true;
}
function full(s, re) {
    return type(s) == 'string' && match(s, re)?.[0] === s;
}
function mac(s) {
    return full(s, /^[A-F0-9][02468ACE](:[A-F0-9]{2}){5}$/) && s !== '00:00:00:00:00:00';
}
function permitted(endpoint, headers, p) {
    const enroll = endpoint === 'enroll';
    if (index(['enroll','auth','hotspots'], endpoint) < 0 ||
        !exact(headers, ['Content-Type','Idempotency-Key',enroll ? 'X-API-Key' : 'Authorization']) ||
        headers['Content-Type'] !== 'application/json' ||
        !full(headers['Idempotency-Key'], /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/) ||
        headers['Idempotency-Key'] === '00000000-0000-0000-0000-000000000000') return false;

    if (enroll) {
        if (!full(headers['X-API-Key'], /^[A-Za-z0-9_-]{43}$/) ||
            !exact(p, ['macAddress','serialNumber','model','osVersion','radios','nonce']) ||
            !full(p.nonce, /^[A-Za-z0-9_-]{43}$/) ||
            !full(p.serialNumber, /^[A-Z0-9][A-Z0-9._-]{0,63}$/) ||
            !full(p.model, /^[A-Za-z0-9][A-Za-z0-9 ._+\/-]{0,63}$/) || !mac(p.macAddress)) return false;
    } else {
        if (!full(headers.Authorization, /^Bearer (sw1_)?[A-Za-z0-9_-]{43}$/)) return false;
        if (endpoint === 'hotspots') return exact(p, ['setupId']) && full(p.setupId, /^[A-Za-z0-9_-]{43}$/);
        if (!exact(p, ['flow','osVersion','timezone','radios']) || p.flow !== 'radio-v1' ||
            !full(p.timezone, /^[a-zA-Z0-9_+\/-]{1,100}$/)) return false;
    }
    if (!full(p.osVersion, /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,31}$/) ||
        type(p.radios) != 'array' || !length(p.radios) || length(p.radios) > 3) return false;
    let seen = {};
    for (let row in p.radios) {
        if (!exact(row, ['band','bssid']) || index(['2.4GHz','5GHz','6GHz'], row.band) < 0 ||
            !mac(row.bssid) || seen[row.band] || seen[row.bssid]) return false;
        seen[row.band] = seen[row.bssid] = true;
    }
    return true;
}
function retryDelay(value) {
    if (type(value) != 'string') return 0;
    const s = trim(value);
    if (full(s, /^[0-9]+$/)) return length(s) > 9 ? 1000000000 : int(s,10);
    const dt = match(s, /^[A-Za-z]{3}, ([0-9]{2}) ([A-Za-z]{3}) ([0-9]{4}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) GMT$/);
    if (!dt || dt[0] !== s) return 0;
    const month = 1 + index(split('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec', ' '), dt[2]);
    if (!month) return 0;
    return max(0, timegm({year:int(dt[3],10), mon:month, mday:int(dt[1],10),
                         hour:int(dt[4],10), min:int(dt[5],10), sec:int(dt[6],10)}) - time());
}
function millis() {
    let t = clock(true);
    return t[0] * 1000 + int(t[1] / 1000000);
}
function failure(reason) {
    return {status:0, body:{error:reason}, retryAfter:0};
}

// uclient's SSL verification checks both the chain and the peer CN/SAN
// against the URL host. Never call redirect(), set_proxy_url() or set_url().
function exchange(h, endpoint, headers, data) {
    const end = millis() + timeout;
    let done = false, status = 0, size = null, body = '', retryAfter = 0;
    let result = null;
    const transient = {status:503, body:{}, retryAfter:0};
    h.client = uclient.new(base + endpoint, null, {
        header_done: function() {
            if (done) return;
            const meta = h.client.get_headers();
            status = h.client.status().status;
            retryAfter = retryDelay(meta['retry-after']);
            if (index([429,502,503,504], status) >= 0) {
                result = {status,body:{},retryAfter};
                done = true;
                return;
            }
            const mime = lc(trim(split(meta['content-type'] ?? '', ';')[0]));
            if (exists(meta,'content-length')) size = int(meta['content-length'],10);
            if (status < 200 || status >= 300 && status < 400 || status > 599 ||
                mime !== 'application/json' || size != null && (size < 0 || size > maxBytes)) {
                result = {status,body:{error:'invalid_gateway_response'},retryAfter};
                done = true;
            }
        },
        data_read: function() {
            if (done) return;
            const part = h.client.read(maxBytes + 1 - length(body));
            if (part != null) body += part;
            if (length(body) > maxBytes) {
                result = {status,body:{error:'invalid_gateway_response'},retryAfter};
                done = true;
            }
        },
        data_eof: function() {
            if (done) return;
            if (!status || !h.client.status().data_eof || (size != null && size != length(body)))
                result = transient;
            done = true;
        },
        error: function() { if (!done) { result = transient; done = true; } }
    });
    const c = h.client;
    if (!c || !c.ssl_init({verify:true,ca_files:[ca]}) || !c.set_timeout(timeout))
        return failure('tls_unavailable');
    if (!c.connect() || millis() >= end || !c.request('POST', {headers, post_data:data}))
        return transient;
    // Do not end the daemon's outer uloop. Serialise nested input until
    // the active exchange finishes, including if several requests arrive.
    while (!done && !loop.cancelling()) {
        const remaining = end - millis();
        if (remaining <= 0 || loop.run(min(remaining,50)) == null) return transient;
    }
    if (!done || millis() > end) return transient;
    if (result) return result;
    let parsed;
    try { parsed = json(body); } catch (_) { parsed = null; }
    return {status,body:type(parsed) == 'object' ? parsed : {error:'invalid_gateway_response'},retryAfter};
}

export function post(endpoint, headers, payload) {
    if (!LIVE_GATEWAY) return failure('gateway_disabled');
    if (busy) return failure('busy');
    const h = {};
    let reply;
    busy = true;
    try {
        if (!permitted(endpoint, headers, payload)) reply = failure('invalid_request');
        else {
            const data = sprintf('%J', payload);
            reply = length(data) > maxBytes ? failure('invalid_request') : exchange(h, endpoint, headers, data);
        }
    } catch (_) { reply = failure('gateway_error'); }
    if (h.client) { try { h.client.free(); } catch (_) {} }
    busy = false;
    return reply;
}
