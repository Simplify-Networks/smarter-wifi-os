'use strict';
'require baseclass';
'require rpc';

// The authenticated LuCI dispatcher supplies the session. An editor never sends
// a device identity, a password, or a flag claiming the connection is secure.
const call=rpc.declare({object:'simplify.registration',method:'call',params:['action','params'],reject:true,nobatch:true});
const unavailable=()=>({ok:false,error:'invalid_device'});
const fields={state:[],auth:[],poll:['ticket'],resume:[],discard:['ticket'],kept:['draftId'],
  hostState:[],hostLogin:['provider','newUser','registered'],hostLogout:[],hostUsage:[],hostContinue:[],
  hostPolicy:['hotspotId','access','pricing','approved'],
  apply:['draftId'],confirm:['draftId'],rollback:['draftId'],
  mockDetails:['ticket'],mockSignIn:['page','provider','newUser','registered','declined'],
  mockCreate:['page','mode','networks','country','timezone','latitude','longitude','access','pricing']};
const timing=['state','interval','expiresIn','retryAfter'],draft=['state','draftId','mode','networks','access','pricing','price','currency'];
const applying=['state','draftId','timeout','expiresIn'];
const host=['state','canContinue','account','router','networks'];
const resultFields={state:['mockTicket','ticket',...timing,...applying],auth:['loginUrl','mockTicket','ticket',...timing],
  hostState:host,hostLogin:host,hostLogout:host,hostPolicy:host,hostContinue:['mockTicket','ticket',...timing],
  hostUsage:[...host,'updatedAt','usage'],
  poll:[...draft,...timing],resume:draft,kept:['state'],discard:['state'],
  apply:applying,confirm:['state'],rollback:['state'],
  mockDetails:['page','bands','model','timezone'],mockSignIn:[],mockCreate:[]};
function project(source,keys){
  const obj={};
  for(const k of keys)if(Object.hasOwn(source,k))obj[k]=source[k];
  return obj;
}
function localHttp(){
  if(location.protocol!=='http:')return false;
  const host=location.hostname;
  return /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host)&&/^[\d.]+$/.test(host)||
    /^\[(?:::1|(?:f[cd][a-f\d]{2}|fe[89ab][a-f\d]):[a-f\d:]+)\]$/i.test(host)||
    /^(?:[a-z\d-]+|[a-z\d.-]+\.(?:lan|home\.arpa|local|localhost))$/i.test(host);
}
// Only the separate HTTPS controller may return plaintext. It must independently
// check TLS, CSRF token and ownership. Generic rpcd responses stay masked.
async function reveal(draftId){
  if(!L.env.token||typeof draftId!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(draftId))throw Error();
  const response=await fetch(L.url('admin','simplify','wifi','reveal'),{
    method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({token:L.env.token,draftId}),cache:'no-store',redirect:'error'
  });
  if(!response.ok)throw Error();
  const result=await response.json();
  if(result?.ok!==true||result.state!=='pending'||result.draftId!==draftId||!Array.isArray(result.networks))throw Error();
  return result;
}
return baseclass.extend({
  async request(action,params={}){
    try{
      const sid=rpc.getSessionID(),secure=location.protocol==='https:';
      if((!secure&&!localHttp())||!sid||/^0+$/.test(sid)||!Object.hasOwn(fields,action)||
         Object.keys(params).some(k=>!fields[action].includes(k)))return unavailable();
      let result=await call(action,project(params,fields[action]));
      if(sid!==rpc.getSessionID()||typeof result?.ok!=='boolean')return unavailable();
      if(result.ok&&result.state==='pending'&&['poll','resume'].includes(action)){
        if(!Array.isArray(result.networks)||!result.networks.length)return {ok:false,error:'invalid_gateway_response'};
        if(secure&&result.networks.some(n=>n.passwordMasked===true)){
          try{result=await reveal(result.draftId)}
          catch{return {ok:false,error:'reveal_unavailable'}}
          if(sid!==rpc.getSessionID())return unavailable();
        }
      }
      const reply=project(result,result.ok?resultFields[action]:['error','retryAfter']);
      if(result.ok&&action.startsWith('host')){
        if(reply.router)reply.router=project(reply.router,['name','model','timezone']);
        if(reply.account)reply.account=project(reply.account,['provider','name']);
        if(reply.networks)reply.networks=reply.networks.map(n=>project(n,
          ['hotspotId','ssid','bands','access','pricing','approved','price','currency']));
        if(reply.usage){
          const totals=(values,count)=>Array.isArray(values)&&values.length===count&&
            values.every(n=>Number.isFinite(n)&&n>=0)?values:null;
          reply.usage=reply.usage.map(row=>({
            hotspotId:row.hotspotId,hourly:totals(row.hourly,24),daily:totals(row.daily,31)
          }));
        }
      }else if(result.ok&&reply.networks)reply.networks=reply.networks.map(n=>({
        ...project(n,['ssid',secure?'password':'passwordMasked','hotspotId']),
        radios:n.radios.map(row=>project(row,['band','bssid','profile','previousSsid']))
      }));
      return {ok:result.ok,...reply};
    }catch{return unavailable()}
  }
});
