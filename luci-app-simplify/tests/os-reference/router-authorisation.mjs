// Node 24 reference for a privileged router service. Never bundle into a browser.
// Keep one active operation per physical router. Callers retain the same UUID and
// registration details across retries, including recovery after a lost response.
import { ensureDeviceCredential, automaticCredential } from './router-enrollment.mjs';
import { radios, radioResult } from './radio-contract.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

const origin = 'https://register.simplify.network';
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
function requireValue(condition, message = 'invalid_gateway_response') {
  if (!condition) throw new Error(message);
}

export async function authoriseRouter({ credential, provisioning, requestId, details, showLogin, signal },
  { transport = fetch, wait = sleep, now = Date.now } = {}) {
  requireValue(uuid(requestId), 'provisioning_required');
  const { wifiName, osVersion, latitude, longitude, country, timezone, access, pricing } = details;
  const multi = details.flow === 'radio-v1';
  requireValue(multi || !Object.hasOwn(details,'flow') && ['Public','Private'].includes(access) && ['Free','Paid'].includes(pricing), 'invalid_options');
  const paid = pricing === 'Paid';
  const registration = multi ? {flow:'radio-v1',osVersion,timezone,radios:radios(details.radios)} : { wifiName, osVersion, latitude, longitude, country, timezone, access, pricing };
  if (credential == null && provisioning && multi) {
    credential = await ensureDeviceCredential({...provisioning,signal},{transport,wait});
  }
  requireValue(opaque(credential) || (multi && automaticCredential(credential)), 'provisioning_required');
  const headers = { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json',
    'Idempotency-Key': requestId };
  let deadline = now() + 600000;
  const remaining = () => {
    signal?.throwIfAborted();
    const ms = deadline - now();
    requireValue(ms > 0, 'sign_in_required');
    return ms;
  };
  async function pause(seconds) {
    await wait(Math.min(remaining(), seconds * 1000), undefined, { signal });
    remaining();
  }
  async function post(path, data) {
    const body = JSON.stringify(data);
    for (let attempt = 0; ; attempt++) {
      const timeout = AbortSignal.timeout(Math.min(remaining(),15000));
      let response, result;
      try {
        response = await transport(origin + '/os/v1/' + path, {
          method: 'POST', headers, body, redirect: 'error', cache: 'no-store',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout
        });
        if (![429,502,503,504].includes(response.status)) {
          result = await response.json();
          remaining();
          if (![200,201,202].includes(response.status)) {
            const error = result?.error;
            throw new Error(typeof error === 'string' && /^[a-z_]{1,48}$/.test(error)
              ? error : 'gateway_rejected');
          }
          return { result, status: response.status, retry: Number(response.headers.get('retry-after')) };
        }
        await response.body?.cancel();
      } catch (e) {
        signal?.throwIfAborted();
        if (!(e instanceof TypeError || e.name === 'TimeoutError' || e instanceof SyntaxError)) throw e;
      }
      requireValue(attempt < 3, 'gateway_unavailable');
      const delay = Number(response?.headers.get('retry-after'));
      await pause(Math.max(5 * 2 ** attempt, Number.isFinite(delay) ? delay : 0));
    }
  }
  const { result: setup, status } = await post('auth', registration);
  requireValue(status === 201 && opaque(setup?.setupId) && setup.expiresIn === 600 && setup.interval === 5);
  const url = new URL(setup.loginUrl);
  requireValue(url.origin === origin && url.pathname === '/os/v1/login' && !url.username && !url.password &&
    !url.hash && url.searchParams.size === 1 && opaque(url.searchParams.get('ticket')));
  // Deliver only this link to the initiating local admin session. Do not await sign-in here.
  await showLogin(url.href);
  let seconds = setup.interval;
  for (;;) {
    await pause(seconds);
    const { result, status, retry } = await post('hotspots', { setupId: setup.setupId });
    if (status === 202) {
      requireValue(result?.status === 'authorization_pending' && Number.isInteger(result.interval) &&
        result.interval >= 5 && Number.isInteger(result.expiresIn) && result.expiresIn > 0);
      deadline = Math.min(deadline, now() + result.expiresIn * 1000);
      seconds = Math.max(result.interval, Number.isFinite(retry) ? retry : 0);
      continue;
    }
    if (multi) {
      try {
        const {success, ...draft} = radioResult(result,registration.radios);
        return draft;
      } catch { throw new Error('invalid_gateway_response'); }
    }
    const { success, hotspotId, ssid, password, price, currency } = result ?? {};
    requireValue(success === true && uuid(hotspotId) && typeof ssid === 'string' &&
      ssid.startsWith(wifiName + '-') && ssid.length === wifiName.length + 17 &&
      (paid ? /-[A-Z2-9]{7}@simplify$/ : /-[A-Z2-9]{7}@Simplify$/).test(ssid) && Buffer.byteLength(ssid) <= 32 &&
      typeof password === 'string' && /^[ -~]{8,63}$/.test(password) && result.access === access &&
      result.pricing === pricing && Number.isFinite(price) && (paid ? price > 0 : price === 0) &&
      typeof currency === 'string' && /^[A-Z]{3}$/.test(currency));
    // This is a local draft, never an instruction to apply settings automatically.
    return { hotspotId, ssid, password, access, pricing, price, currency };
  }
}
