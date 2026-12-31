// Privileged daemon only. Serialize calls per physical router. Store.read() and
// store.replace(record) use protected durable storage. replace must be atomic.
// Never expose a claim, API key or credential to browser code, logs or URLs.
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { radios } from './radio-contract.mjs';

const url = 'https://register.simplify.network/os/v1/enroll';
const key = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const automaticCredential = value => typeof value === 'string' && /^sw1_[A-Za-z0-9_-]{43}$/.test(value);

function claim(device,nonce) {
  const {macAddress,serialNumber,model,osVersion} = device;
  if (typeof macAddress !== 'string' || !/^[A-F0-9][02468ACE](:[A-F0-9]{2}){5}$/.test(macAddress) ||
      macAddress === '00:00:00:00:00:00' ||
      typeof serialNumber !== 'string' || !/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(serialNumber) ||
      typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._+/-]{0,63}$/.test(model) ||
      typeof osVersion !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,31}$/.test(osVersion))
    throw new Error('invalid_hardware');
  return {macAddress,serialNumber,model,osVersion,radios:radios(device.radios),nonce};
}

export async function ensureDeviceCredential({store,apiKey,device,signal},
  {transport=fetch,wait=sleep}={}) {
  signal?.throwIfAborted();
  const state = await store.read();
  if (state?.credential !== undefined) {
    if (!automaticCredential(state.credential) && !key(state.credential)) throw new Error('invalid_device');
    return state.credential;
  }
  if (!key(apiKey)) throw new Error('provisioning_required');
  // Only a truly empty store may start a new claim. Do not reset after network
  // errors, credential revocation or a failed local write.
  const pending = state == null ? {
    requestId:randomUUID(), payload:claim(device,randomBytes(32).toString('base64url'))
  } : state.pending;
  if (!key(pending?.payload?.nonce) || typeof pending.requestId !== 'string' ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(pending.requestId))
    throw new Error('pending_enrollment_mismatch');
  // A firmware update during an interrupted claim must keep the original
  // version in that claim. Compare all hardware fields before resuming.
  const original = claim(pending.payload,pending.payload.nonce);
  const current = claim(device,original.nonce);
  const body = JSON.stringify(original);
  if (JSON.stringify({...current,osVersion:original.osVersion}) !== body)
    throw new Error('pending_enrollment_mismatch');
  if (state == null) await store.replace({pending});
  for (let attempt=0; ; attempt++) {
    signal?.throwIfAborted();
    let delay = 5 * 2 ** attempt;
    let data, status;
    try {
      const timeout = AbortSignal.timeout(15000);
      const response = await transport(url,{
        method:'POST',redirect:'error',cache:'no-store',body,
        signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
        headers:{'Content-Type':'application/json','X-API-Key':apiKey,'Idempotency-Key':pending.requestId}
      });
      status = response.status;
      if ([429,502,503,504].includes(status)) {
        const retry = Number(response.headers.get('retry-after'));
        if (Number.isFinite(retry) && retry > delay) delay = retry;
        await response.body?.cancel();
      } else {
        data = await response.json();
        if (![200,201].includes(status)) {
          const error = data?.error;
          throw new Error(typeof error === 'string' && /^[a-z_]{1,48}$/.test(error) ? error : 'enrollment_rejected');
        }
        if (data?.success !== true || !automaticCredential(data.deviceCredential))
          throw new Error('invalid_gateway_response');
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof TypeError || error.name === 'TimeoutError' || error instanceof SyntaxError)) throw error;
      data = undefined;
    }
    if (data) {
      const credential = data.deviceCredential;
      await store.replace({credential});
      return credential;
    }
    if (attempt >= 3 || delay > 300) throw new Error('gateway_unavailable');
    await wait(delay*1000,undefined,{signal});
  }
}
