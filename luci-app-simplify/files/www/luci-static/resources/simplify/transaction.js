'use strict';
'require baseclass';
'require rpc';

// Internal API for the WAN, LAN, system and firewall planners. Never return raw read() values,
// staged diffs, planner exceptions or RPC errors from a planner to a view.
const method=(object,method,params=[])=>rpc.declare({object,method,params,reject:true,nobatch:true});
const access=method('session','access',['scope','object','function']);
const get=method('uci','get',['config']);
const changes=method('uci','changes');
const set=method('uci','set',['config','section','values']);
const add=method('uci','add',['config','type','name','values']);
const remove=method('uci','delete',['config','section']);
const revert=method('uci','revert',['config']);
const apply=method('uci','apply',['timeout','rollback']);
const confirm=method('uci','confirm');
const rollback=method('uci','rollback');
const denied='Your LuCI session needs configuration permissions. Sign in again with an authorised account.';
const pending='Resolve pending changes in LuCI before changing router settings.';
const changed='The settings changed or the draft is invalid. Refresh and review your changes again.';
const staging='Unable to safely stage router settings. Inspect pending changes in LuCI before retrying.';
const active='An earlier change is awaiting confirmation or rollback. Wait for it to finish.';
const expired='The confirmation window has closed. Refresh and verify the current router settings.';
const unknown='Unable to read the router configuration. Check the connection and your session.';
class SafeError extends Error {}
function fail(message){throw new SafeError(message);}
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const ok=x=>x===0||(object(x)&&Object.keys(x).length===0);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const validName=x=>typeof x==='string'&&/^[A-Za-z0-9_]+$/.test(x)&&!['__proto__','constructor','prototype'].includes(x);
const validString=x=>typeof x==='string'&&!/[\u0000\r\n]/.test(x);
let busy=false, transaction=null, lastRead=null;

function sid(){
  const id=rpc.getSessionID();
  if(typeof id!=='string'||!id||/^0+$/.test(id))fail(denied);
  return id;
}
function check(session){if(session!==sid())fail(denied);}
async function call(session,fn,...args){
  check(session);
  const result=await fn(...args);
  check(session);
  return result;
}
async function allowed(session,...args){
  try{return (await call(session,access,...args))?.access===true;}
  catch{return false;}
}
function packages(names){
  // Firewall and system edits each use a separate review and rollback window.
  if(Array.isArray(names)&&names.length===1&&['firewall','system','sqm'].includes(names[0]))return [names[0]];
  if(!Array.isArray(names)||!names.length||Array.from(names).some(k=>k!=='network'&&k!=='dhcp'))fail(changed);
  return [...new Set(names)];
}
async function exclusive(fn){
  if(busy)fail('Wait for the current operation to finish.');
  busy=true;
  try{return await fn(sid());}
  catch(e){if(e instanceof SafeError)throw e;fail(unknown);}
  finally{busy=false;}
}

// uci.apply is session-wide. Inspect all packages, including foreign ones.
// Preserve ordered operations within each package (especially list-add).
async function diff(session){
  const result=await call(session,changes);
  if(!object(result?.changes))fail(pending);
  const rows=Object.create(null);
  for(const [pkg,ops] of Object.entries(result.changes)){
    if(!Array.isArray(ops))fail(pending);
    if(ops.length)rows[pkg]=ops;
  }
  return rows;
}
function matches(actual,expected){
  const names=Object.keys(expected);
  return names.length===Object.keys(actual).length&&names.every(k=>Object.hasOwn(actual,k)&&equal(actual[k],expected[k]));
}
async function inspect(session,names){
  const grants=await Promise.all([
    ...names.map(pkg=>allowed(session,'uci',pkg,'read')),
    allowed(session,'ubus','uci','get'),allowed(session,'ubus','uci','changes')
  ]);
  if(!grants.every(Boolean))fail(denied);
  const write=await Promise.all([
    ...names.map(pkg=>allowed(session,'uci',pkg,'write')),
    ...['set','apply','confirm'].map(action=>allowed(session,'ubus','uci',action))
  ]);
  const firewall=names[0]==='firewall';
  const [canAdd,canDelete]=firewall
    ?await Promise.all(['add','delete'].map(action=>allowed(session,'ubus','uci',action)))
    :[false,false];
  const values={};
  for(const name of names){
    const reply=await call(session,get,name);
    if(!object(reply?.values))fail(unknown);
    values[name]=reply.values;
  }
  const hasPending=Object.keys(await diff(session)).length!==0;
  const reason=transaction?active:hasPending?pending:write.every(Boolean)?'':denied;
  const result={values,writable:!reason,pending:hasPending,reason};
  if(firewall)Object.assign(result,{canAdd:!reason&&canAdd,canDelete:!reason&&canDelete});
  return result;
}

// A planner must not modify the comparison baseline or create virtual sections.
function freezeTree(value){
  if(value && typeof value==='object'){
    Object.freeze(value);
    for(const child of Object.values(value))freezeTree(child);
  }
  return value;
}

// Construct projected UCI rows independently of the server response. rpcd
// removes an existing option before writing a list or converting one to text.
function prepare({values,canAdd,canDelete},makeWrites){
  let writes;
  try{writes=makeWrites(freezeTree(values));}catch{fail(changed);}
  if(writes instanceof Promise){writes.catch(()=>{});fail(changed);}
  if(!Array.isArray(writes))fail(changed);
  const seen=new Set(),actions=[],sections=new Map();
  for(const w of writes){
    if(!object(w)||typeof w.config!=='string'||!Object.hasOwn(values,w.config)||
       !validName(w.id))fail(changed);
    const {config,id,op='set'}=w;
    const firewall=config==='firewall',key=config+'.'+id;
    if(op!=='set'&&(!firewall||!['add','delete'].includes(op)))fail(changed);
    if(sections.has(key)&&(op!=='set'||sections.get(key)!=='set'))fail(changed);
    sections.set(key,op);
    const exists=Object.hasOwn(values[config],id);
    const section=exists?values[config][id]:{};
    const fields={},rows=[];
    const accessRule=firewall&&/^smo_ac_[a-f0-9]{12}$/.test(id)&&(op==='add'?w.type:section['.type'])==='rule';
    if(op==='add'){
      if(!canAdd)fail(denied);
      if(exists||(!accessRule&&w.type!=='redirect')||!/^smo_[a-zA-Z0-9_]+$/.test(id))fail(changed);
      // rpcd records named section creation as "set", not the anonymous "add".
      rows.push(['set',id,w.type]);
    }else{
      if(!exists||!object(section)||(section['.name']!=null&&section['.name']!==id))fail(changed);
      const type=section['.type'];
      if(firewall&&!['redirect','defaults','zone','rule'].includes(type))fail(changed);
      if(op==='delete'){
        if(!canDelete)fail(denied);
        if((type!=='redirect'&&!accessRule)||w.values!==undefined)fail(changed);
        actions.push({config,id,op,rows:[['remove',id]]});
        continue;
      }
    }
    if(!object(w.values))fail(changed);
    if(accessRule){
      const rule={...section,...w.values};
      if(rule.src!=='lan'||rule.dest!=='wan'||rule.target!=='REJECT'||rule.proto!=='all'||
        !/^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/i.test(rule.src_mac)||!['0','1'].includes(rule.enabled))fail(changed);
    }
    for(const [name,input] of Object.entries(w.values)){
      const path=config+'.'+id+'.'+name;
      if(!validName(name)||seen.has(path))fail(changed);
      seen.add(path);
      const isList=Array.isArray(input);
      if(isList?(!input.length||!Array.from(input).every(v=>validString(v)&&v.length>0)):!validString(input))fail(changed);
      if(config==='sqm'&&(section['.type']!=='queue'||isList||!input||!['enabled','interface','download','upload','qdisc','script'].includes(name)))fail(changed);
      if(accessRule&&(isList||!['name','src_mac','src','dest','proto','target','enabled','weekdays','start_time','stop_time'].includes(name)))fail(changed);
      if(config==='system'){
        const allowed=section['.type']==='system'?['hostname','timezone','zonename']:
          section['.type']==='timeserver'&&id==='ntp'?['enabled','server']:[];
        if(!allowed.includes(name) || (name==='server'?(!isList&&input!==''):isList))fail(changed);
      }
      const old=Object.hasOwn(section,name)?section[name]:undefined;
      if(input===''?old===undefined:equal(old,input))continue;
      fields[name]=isList?input.slice():input;
      if(old!==undefined&&(input===''||isList||Array.isArray(old)))rows.push(['remove',id,name]);
      if(isList)for(const value of input)rows.push(['list-add',id,name,value]);
      else if(input!=='')rows.push(['set',id,name,input]);
    }
    if(op==='add'&&!Object.keys(fields).length)fail(changed);
    if(rows.length)actions.push({config,id,op,type:w.type,fields,rows});
  }
  if(!actions.length)fail('There are no changes to apply.');
  return actions;
}

// A rollback can restore the staged draft to this session. Keep only its
// per-package digest in memory, never the raw changes or PPP credentials.
async function marks(rows){
  if(!globalThis.crypto?.subtle)return null;
  const out={};
  for(const name of Object.keys(rows)){
    const bytes=new TextEncoder().encode(JSON.stringify(rows[name]));
    try{
      const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
      out[name]=Array.from(new Uint8Array(digest)).join(',');
    }finally{bytes.fill(0);}
  }
  return out;
}
async function discard(session,expected,hashed){
  try{
    if(!expected||!Object.keys(expected).length||!await allowed(session,'ubus','uci','revert'))return;
    const remaining={...expected};
    // Inspect all remaining packages again before each individual revert.
    for(const name of Object.keys(expected)){
      if(!await allowed(session,'uci',name,'write'))return;
      const staged=await diff(session);
      if(!matchesKeys(staged,remaining))return;
      if(hashed){
        const current=await marks(staged);
        if(!current||!matches(current,remaining)||!matches(await diff(session),staged))return;
      }else if(!matches(staged,remaining))return;
      if(!ok(await call(session,revert,name)))return;
      delete remaining[name];
    }
  }catch{ /* Keep ambiguous or foreign changes for explicit review in LuCI. */ }
}
function matchesKeys(a,b){return equal(Object.keys(a).sort(),Object.keys(b).sort());}
async function expire(session){
  if(!transaction||Date.now()<transaction.deadline)return;
  const tx=transaction;
  transaction=null;
  if(tx.session===session&&!tx.uncertain)await discard(session,tx.marks,true);
}
async function stage(session,names,makeWrites){
  if(transaction)fail(active);
  if(!lastRead||lastRead.session!==session||!names.every(k=>lastRead.names.includes(k)))fail(changed);
  const current=await inspect(session,names);
  if(!current.writable)fail(current.reason);
  const actions=prepare(current,makeWrites);
  const canRollback=await allowed(session,'ubus','uci','rollback');
  const expected={};
  let fingerprints;
  lastRead=null;
  try{
    for(const a of actions){
      if(!matches(await diff(session),expected))fail(pending);
      if(a.op==='add'){
        const reply=await call(session,add,'firewall',a.type,a.id,a.fields);
        if(reply?.section!==a.id)fail(staging);
      }else if(a.op==='delete'){
        if(!ok(await call(session,remove,'firewall',a.id)))fail(staging);
      }else if(!ok(await call(session,set,a.config,a.id,a.fields)))fail(staging);
      (expected[a.config]??=[]).push(...a.rows);
    }
    fingerprints=await marks(expected);
    if(!matches(await diff(session),expected))fail(staging);
  }catch(error){
    await discard(session,expected,false);
    if(error instanceof SafeError)throw error;
    fail(staging);
  }
  const timeout=Math.max(90,Math.min(300,Math.floor(Number(L.env?.apply_rollback)||90)));
  const deadline=Date.now()+timeout*1000;
  check(session);
  transaction={session,deadline,marks:fingerprints,uncertain:false};
  try{
    if(!ok(await call(session,apply,timeout,true)))fail(staging);
  }catch{
    // A transport failure may mean the connection already changed. Never
    // repeat the apply, commit, confirm or clean up an uncertain transaction.
    transaction.uncertain=true;
    fail('OpenWrt did not acknowledge the change. Allow '+timeout+' seconds for rollback, then check LuCI.');
  }
  return {deadline,timeout,canRollback};
}
async function finish(session,keep){
  const tx=transaction;
  if(!tx||Date.now()>=tx.deadline)fail(expired);
  if(tx.session!==session)fail(denied);
  if(tx.uncertain)fail('This change could not be verified. Wait for automatic rollback.');
  if(!await allowed(session,'ubus','uci',keep?'confirm':'rollback'))
    fail(keep?denied:'Early rollback is unavailable. Leave the change unconfirmed until the timer expires.');
  if(Date.now()>=tx.deadline)fail(expired);
  let success=false;
  try{success=ok(await call(session,keep?confirm:rollback));}catch{}
  if(!success)fail('OpenWrt did not acknowledge this request. Check connectivity and retry before the timer expires.');
  transaction=null;
  if(!keep)await discard(session,tx.marks,true);
  return true;
}

return baseclass.extend({
  read(names){
    return exclusive(async session=>{
      const requested=packages(names);
      lastRead=null;
      await expire(session);
      const result=await inspect(session,requested);
      lastRead={session,names:requested};
      return result;
    });
  },
  apply(names,makeWrites){return exclusive(session=>stage(session,packages(names),makeWrites));},
  confirm(){return exclusive(session=>finish(session,true));},
  rollback(){return exclusive(session=>finish(session,false));}
});
