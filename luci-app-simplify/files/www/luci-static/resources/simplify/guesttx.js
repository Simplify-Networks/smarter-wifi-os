'use strict';
'require baseclass';
'require rpc';
'require simplify.guestplan as planner';

// Session-bound guest setup. Only the dedicated guest planner supplies writes.
// Passwords are never included in the projected state returned to the screen.
const packages=['network','dhcp','firewall','wireless'];
const method=(object,method,params=[])=>rpc.declare({object,method,params,reject:true,nobatch:true});
const access=method('session','access',['scope','object','function']);
const get=method('uci','get',['config']);
const changes=method('uci','changes');
const set=method('uci','set',['config','section','values']);
const add=method('uci','add',['config','type','name','values']);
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
const dump=method('network.interface','dump'),dev=method('network.device','status',['name']);
const info=method('iwinfo','info',['device']),assoc=method('iwinfo','assoclist',['device']);
const exec=method('file','exec',['command','params']);
const isolation='Unable to verify the guest bridge, firewall or Wi-Fi. Check the router, retry or undo the changes.';
const validate=async session=>(await call(session,exec,'/sbin/fw4',['check'])).code===0;
async function inspect(session){
  const read=await Promise.all(packages.map(pkg=>allowed(session,'uci',pkg,'read')));
  if(!read.every(Boolean))fail(denied);
  const write=await Promise.all([...packages.map(pkg=>allowed(session,'uci',pkg,'write')),
    ...['add','set','apply','confirm','rollback','revert'].map(action=>allowed(session,'ubus','uci',action))]);
  if(Object.keys(await diff(session)).length)fail(pending);
  const values={};
  const [interfaces,...results]=await Promise.all([call(session,dump),...packages.map(pkg=>call(session,get,pkg))]);
  packages.forEach((pkg,i)=>{values[pkg]=results[i]?.values});
  const model=planner.parse(values,interfaces?.interface);
  const guest=values.wireless?.smo_guest;
  return {model,link:interfaces?.interface?.find(n=>n.interface==='smo_guest'),writable:write.every(Boolean),
    mark:(await marks({key:guest?.key||''}))?.key};
}
async function status(session,x){
  const {model,link}=x;
  const result={ready:false,clients:null};
  try{
    const hook=await call(session,exec,'/usr/libexec/smarterwifi-fw-status',[]);
    if(hook.code!==0||hook.stdout.trim()!=='active')return result;
    if(!model.exists)return {ready:true,clients:null};
    if(!link?.up||link.device!=='br-smo-guest'||!link['ipv4-address']?.some(a=>a.address==='192.168.77.1'&&a.mask===24))return result;
    const [device,input,forward,local,out]=await Promise.all([call(session,dev,'br-smo-guest'),
      ...['input','forward','input_smo_guest','forward_smo_guest'].map(async chain=>{
        const r=await call(session,exec,'/usr/sbin/nft',['list','chain','inet','fw4',chain]);
        return r.code===0?r.stdout:'';
      })]);
    const members=device?.['bridge-members'];
    if(!device?.up||device.type!=='bridge'||!Array.isArray(members)||members.length!==(model.enabled?1:0))return result;
    if(!input.includes('iifname "br-smo-guest" jump input_smo_guest')||
        !forward.includes('iifname "br-smo-guest" jump forward_smo_guest')||
        !local.includes('Guest DHCP')||!local.includes('Guest DNS')||!local.includes('jump reject_from_smo_guest')||
        !out.includes('jump accept_to_wan')||!out.includes('jump reject_to_smo_guest')||out.includes('accept_to_lan'))return result;
    if(model.enabled){
      const ap=await call(session,info,members[0]);
      if(ap.mode!=='Master'||ap.ssid!==model.ssid||!ap.encryption?.enabled||!ap.encryption.wpa?.includes(2))return result;
      const stations=await call(session,assoc,members[0]).catch(()=>null);
      if(Array.isArray(stations?.results))result.clients=stations.results.length;
    }
    result.ready=true;
  }catch{}
  return result;
}
async function read(session){
  lastRead=null;
  await expire(session);
  if(transaction)fail(active);
  const x=await inspect(session);
  if(!x.model.supported)return {model:x.model,writable:false};
  const live=await status(session,x);
  check(session);
  lastRead={session,revision:x.model.revision,mark:x.mark};
  return {model:x.model,live,writable:!!(x.writable&&x.mark&&live.ready)};
}
async function stage(session,draft,reviewed){
  if(transaction)fail(active);
  const x=await inspect(session);
  if(!x.writable)fail(denied);
  if(!x.mark||lastRead?.session!==session||lastRead.revision!==x.model.revision||lastRead.mark!==x.mark)fail(changed);
  if(!(await status(session,x)).ready||!await validate(session))fail(isolation);
  let plan;
  try{plan=planner.plan(x.model,draft)}catch{fail(changed)}
  if(!equal(reviewed,plan.rows))fail(changed);
  const nextMark=draft.key?(await marks({key:draft.key})).key:x.mark;
  if(x.model.exists&&draft.key&&nextMark===x.mark)fail('Choose a new guest password or leave it blank to keep the current one.');
  lastRead=null;
  const expected={};
  let fingerprints;
  try{
    for(const {config,id,type,op,values} of plan.writes){
      if(!matches(await diff(session),expected))fail(pending);
      const rows=[];
      if(op==='add'){
        if((await call(session,add,config,type,id,values))?.section!==id)fail(staging);
        rows.push(['set',id,type]);
      }else if(op!=='set'||config!=='wireless'||id!=='smo_guest'||!ok(await call(session,set,config,id,values)))fail(staging);
      for(const [key,value] of Object.entries(values))rows.push(['set',id,key,value]);
      (expected[config]??=[]).push(...rows);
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
  transaction={session,deadline,marks:fingerprints,uncertain:false,ssid:draft.ssid,enabled:draft.enabled,mark:nextMark};
  try{
    if(!ok(await call(session,apply,timeout,true)))fail(staging);
  }catch{
    transaction.uncertain=true;
    fail('OpenWrt did not acknowledge the change. Allow '+timeout+' seconds for rollback, then check LuCI.');
  }
  return {deadline,timeout,canRollback:true};
}
async function finish(session,keep){
  const tx=transaction;
  if(!tx||Date.now()>=tx.deadline)fail(expired);
  if(tx.session!==session)fail(denied);
  if(tx.uncertain)fail('Wait for automatic rollback.');
  if(keep){
    const x=await inspect(session);
    if(!x.model.supported||!x.model.exists||x.model.ssid!==tx.ssid||x.model.enabled!==tx.enabled||
       x.mark!==tx.mark||!(await status(session,x)).ready||!await validate(session))fail(isolation);
  }
  if(Date.now()>=tx.deadline)fail(expired);
  if(!ok(await call(session,keep?confirm:rollback)))fail('OpenWrt could not confirm your request. Wait for rollback.');
  transaction=null;
  if(!keep)await discard(session,tx.marks,true);
}
return baseclass.extend({
  read:()=>exclusive(read),
  apply:(draft,rows)=>exclusive(session=>stage(session,draft,rows)),
  confirm:()=>exclusive(session=>finish(session,true)),
  rollback:()=>exclusive(session=>finish(session,false))
});
