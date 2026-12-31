'use strict';
// Privileged, single-writer enrolment. No filesystem paths or device attributes
// are accepted from local RPC. The test namespace is disjoint from live data.
import * as fs from 'fs';

const production='/etc/simplify-private', sandbox='/etc/simplify-mock';
const bands=['2.4GHz','5GHz','6GHz'];
const uid=0;
let root=null, lock=null, failed=false, inFlight=false;
function fits(value,re){
    if (type(value)!='string') return false;
    const m=match(value,re);
    return !!m && m[0]===value;
}
function key(s){return fits(s,/^[A-Za-z0-9_-]{43}$/);}
function automatic(s){return fits(s,/^sw1_[A-Za-z0-9_-]{43}$/);}
export function credential(s){return key(s)||automatic(s);}
function requestId(s){return fits(s,/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/) &&
    s!='00000000-0000-0000-0000-000000000000';}
function err(reason){return {ok:false,error:reason};}
function storageError(){failed=true;die('storage_error');}
function need(ok){if (!ok) storageError();}
function syncDisk(){
    // ucode flush() only drains stdio. BusyBox sync waits for the filesystem,
    // including the renamed directory entry. No private material on argv.
    need(system(['/bin/sync'])===0);
}
export function uuid(){
    const id=trim(fs.readfile('/proc/sys/kernel/random/uuid',64));
    if (!requestId(id)) die('random_unavailable');
    return id;
}
export function randomToken(){
    const bytes=fs.readfile('/dev/urandom',32);
    if (type(bytes)!='string'||length(bytes)!=32) die('random_unavailable');
    const token=replace(replace(replace(b64enc(bytes),/\+/g,'-'),/\//g,'_'),/=+$/,'');
    if (!key(token)) die('random_unavailable');
    return token;
}
function statOrMissing(path){
    const st=fs.lstat(path);
    if (st==null && fs.error()!='No such file or directory') storageError();
    return st;
}
function directory(){
    need(!failed && lock && root && fs.realpath(root)===root);
    const d=fs.lstat(root);
    need(d?.type==='directory' && d.uid===uid && d.mode===0700);
}
function privateFile(path){
    const st=statOrMissing(path);
    if (st) need(st.type==='file' && st.uid===uid && st.nlink===1 &&
        (st.mode===0600 || st.mode===0400));
    return st;
}
function read(name,limit){
    directory();
    const path=root+'/'+name, st=privateFile(path);
    if (!st) return null;
    need(st.size>0 && st.size<=limit);
    const s=fs.readfile(path,limit+1);
    need(type(s)==='string' && length(s)===st.size);
    return s;
}
function secret(name){
    const s=read(name,64);
    if (s==null || substr(s,-1)!=='\n') return s;
    return substr(s,0,length(s)-(substr(s,-2)==='\r\n'?2:1));
}
function replaceFile(name,bytes){
    directory();
    const path=root+'/'+name, tmp=path+'.new';
    privateFile(path);
    // Only our root-owned, single-link temporary file can be left by a crash.
    if (privateFile(tmp)) need(fs.unlink(tmp));
    let f=fs.open(tmp,'wx',0600);
    need(!!f);
    const wrote=f.write(bytes), flushed=f.flush(), closed=f.close();
    if (wrote!==length(bytes)||!flushed||!closed){fs.unlink(tmp);storageError();}
    need(privateFile(tmp)?.size===length(bytes) && read(name+'.new',length(bytes))===bytes);
    syncDisk();
    need(fs.rename(tmp,path));
    syncDisk();
    need(read(name,length(bytes))===bytes);
}
export function initStore(path){
    if (path!==production && path!==sandbox) die('storage_error');
    if (lock){need(root===path);directory();return true;}
    const d=statOrMissing(path);
    if (!d) need(fs.mkdir(path,0700));
    else need(d.type==='directory' && d.mode===0700 && d.uid===uid);
    root=path;
    lock=fs.open(path,'r');
    need(lock && lock.lock('xn'));
    directory();
    if (root===sandbox && read('enrollment.key',64)==null)
        replaceFile('enrollment.key',randomToken());
    return true;
}

function mac(s){
    return fits(s,/^[A-F0-9][02468ACE](:[A-F0-9]{2}){5}$/) && s!='00:00:00:00:00:00';
}
function hardware(d,nonce){
    if (type(d)!='object' || !mac(d.macAddress) ||
        !fits(d.serialNumber,/^[A-Z0-9][A-Z0-9._-]{0,63}$/) ||
        !fits(d.model,/^[A-Za-z0-9][A-Za-z0-9 ._+\/-]{0,63}$/) ||
        !fits(d.osVersion,/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,31}$/) ||
        type(d.radios)!='array'||length(d.radios)<1||length(d.radios)>3) return null;
    let seen={}, radios=[];
    for (let r in d.radios){
        if (type(r)!='object'||length(keys(r))!==2||index(bands,r.band)<0||
            !mac(r.bssid)||seen[r.band]||seen[r.bssid]) return null;
        seen[r.band]=seen[r.bssid]=true;
        push(radios,{band:r.band,bssid:r.bssid});
    }
    sort(radios,(x,y)=>index(bands,x.band)-index(bands,y.band));
    return {macAddress:d.macAddress,serialNumber:d.serialNumber,model:d.model,
        osVersion:d.osVersion,radios,nonce};
}
function validStore(s){
    if (type(s)!='object') return false;
    if (exists(s,'hold') && !fits(s.hold,/^[a-z_]{1,48}$/)) return false;
    if (exists(s,'credential')) return credential(s.credential)&&!exists(s,'pending');
    if (!exists(s,'pending')) return false;
    const p=s.pending;
    if (type(p)!='object'||!requestId(p.requestId)||!key(p.payload?.nonce)||
        type(p.retries)!='int'||p.retries<0||p.retries>3||
        type(p.next)!='int'||p.next<0) return false;
    const canonical=hardware(p.payload,p.payload.nonce);
    return !!canonical && sprintf('%J',canonical)===sprintf('%J',p.payload);
}
export function saveStore(record){
    need(validStore(record));
    const encoded=sprintf('%J',record);
    need(length(encoded)<=65536);
    replaceFile('state.json',encoded);
    // Detect accidental loss of just the device record. A complete factory
    // wipe must also be detected by the gateway's duplicate-identity check.
    if (!privateFile(root+'/claimed')) replaceFile('claimed','1');
    return true;
}
export function loadStore(){
    const raw=read('state.json',65536);
    if (raw===null){
        need(!privateFile(root+'/claimed') && !privateFile(root+'/state.json.new'));
        const legacy=secret('device.key');
        if (legacy===null) return {};
        need(credential(legacy));
        const state={credential:legacy};
        saveStore(state);
        return state;
    }
    let record;
    try{record=json(raw);}catch(e){storageError();}
    need(validStore(record));
    if (!privateFile(root+'/claimed')) replaceFile('claimed','1');
    return record;
}
function persist(store,next){
    saveStore(next);
    for (let k in keys(store)) if (!exists(next,k)) delete store[k];
    for (let k,v in next) store[k]=v;
}
export function hold(store,reason){
    persist(store,{...store,hold:reason});
    return err(reason);
}
// For the root operator after reviewing a pending claim. No RPC exposes
// this function. Never clear a denial, conflict or revoked device here.
export function resumeClaim(store){
    if (!validStore(store)||!store.pending ||
        index(['inventory_limit_reached','gateway_unavailable','invalid_enrollment_key'],store.hold)<0)
        return false;
    const next={...store,pending:{...store.pending,retries:0,next:0}};
    delete next.hold;
    persist(store,next);
    return true;
}
export function available(store,device){
    if (failed || type(store)!='object' || (length(keys(store)) && !validStore(store))) return 'storage_error';
    if (store.hold) return store.hold;
    if (credential(store.credential)) return null;
    const pending=store.pending;
    const d=hardware(device,pending?.payload?.nonce);
    if (pending && (!d || sprintf('%J',{...d,osVersion:pending.payload.osVersion})!==sprintf('%J',pending.payload)))
        return 'pending_enrollment_mismatch';
    if (!d) return 'invalid_hardware';
    if (!key(secret('enrollment.key'))) return 'provisioning_required';
    return null;
}
function step(store,device,post,now){
    const problem=available(store,device);
    if (problem) return err(problem);
    if (store.credential) return {ok:true,credential:store.credential};
    const apiKey=secret('enrollment.key');
    if (!key(apiKey)) return err('provisioning_required');
    if (!store.pending){
        const pending={requestId:uuid(),payload:hardware(device,randomToken()),retries:0,next:0};
        persist(store,{...store,pending});
    }
    const p=store.pending;
    if (p.next>now) return {ok:false,error:'enrollment_pending',retryAfter:p.next-now};
    let reply;
    const started=time();
    try{
        reply=post('enroll',{'Content-Type':'application/json','X-API-Key':apiKey,
            'Idempotency-Key':p.requestId},json(sprintf('%J',p.payload)));
    }catch(e){reply={status:0};}
    const status=reply?.status, body=reply?.body;
    if (status===0 || index([429,502,503,504],status)>=0){
        const requested=type(reply.retryAfter)=='int'?reply.retryAfter:0;
        const delay=max(5<<p.retries,requested);
        if (p.retries>=3||delay>300) return hold(store,'gateway_unavailable');
        persist(store,{...store,pending:{...p,retries:p.retries+1,next:now+max(0,time()-started)+delay}});
        return {ok:false,error:'enrollment_pending',retryAfter:delay};
    }
    if (status===200 || status===201){
        if (body?.success!==true || !automatic(body.deviceCredential))
            return hold(store,'invalid_gateway_response');
        const next={...store,credential:body.deviceCredential};
        delete next.pending;
        persist(store,next);
        return {ok:true,credential:store.credential};
    }
    let reason='enrollment_rejected';
    if (status===401) reason='invalid_enrollment_key';
    if (status===403) reason=body?.error==='inventory_limit_reached'?'inventory_limit_reached':'device_not_authorised';
    if (status===409) reason='already_enrolled';
    return hold(store,reason);
}
export function ensureCredential(store,device,post,now){
    if (inFlight) return err('busy');
    inFlight=true;
    let result;
    try{result=step(store,device,post,now);}
    catch(e){result=err(failed?'storage_error':'enrollment_unavailable');}
    inFlight=false;
    return result;
}
