"""Offline integration checks for the shipped ucode enrolment and registration logic.

Run with UCODE=/path/to/ucode python3 tests/registration_native_test.py.
Clock, entropy, digest, gateway, devices, storage and router RPCs are deterministic
test doubles. Neither a router nor a network module is loaded.
"""
import os
from pathlib import Path
import subprocess
import tempfile

SERVICE = Path(__file__).resolve().parents[1] / 'files/usr/share/simplify'
UCODE = os.environ.get('UCODE', 'ucode')


def enrollment():
    """Keep hardware checks, record validation, state transitions and retry decisions."""
    source = (SERVICE / 'enrollment.uc').read_text()
    return (source[source.index('const bands='):source.index('function syncDisk(')]
            + source[source.index('function mac('):source.index('export function saveStore(')]
            + STORE
            + source[source.index('function persist('):])


STORE = r"""
export const io={now:1800000000,seq:0,vendor:sprintf('%043d',1)};
function time(){return io.now;}
export function uuid(){return sprintf('%08x-abcd-4123-8def-0123456789ab',++io.seq);}
export function randomToken(){return sprintf('%08x%035d',++io.seq,100);}
function secret(name){return name==='enrollment.key'?io.vendor:null;}
export function initStore(){return true;}
export function saveStore(value){
    need(validStore(value));
    io.saved=sprintf('%J',value);
    return true;
}
export function loadStore(){
    if (!io.saved) return {};
    const value=json(io.saved);
    need(validStore(value));
    return value;
}
"""

DOUBLE = r"""
'use strict';
import { io, loadStore, saveStore, initStore, randomToken, uuid, credential, available,
         hold, ensureCredential } from './enrollment.uc';
import * as host from './mock-host.uc';
const zones={'Asia/Kuala_Lumpur':'MYT'};
const LIVE_GATEWAY=scenario==='scripted'; // local post() double only
const admin='11111111111111111111111111111111', renewed='22222222222222222222222222222222';
const outsider='33333333333333333333333333333333';
const baseRadios=[
    {profile:'primary24',band:'2.4GHz',bssid:'02:01:02:03:04:10',device:'radio0',radio:'phy0-ap0',security:'psk2'},
    {profile:'primary5',band:'5GHz',bssid:'02:01:02:03:04:11',device:'radio1',radio:'phy1-ap0',security:'sae-mixed'}
];
function clone(o){return json(sprintf('%J',o));}
function time(){return io.now;}
function clock(){return [io.now,0];}
const marks=[];
function sha256(s){
    if (index(marks,s)<0)push(marks,s);
    return sprintf('%064x',index(marks,s)+1);
}
function readfile(path){
    if (path==='/tmp/sysinfo/board_name')return scenario==='qemu'?'qemu-standard-pc-i440fx-piix-1996':'test-fixture';
    if (path==='/sys/class/net/eth0/address')return '02:01:02:03:04:00';
    if (path==='/proc/sys/kernel/random/boot_id')return 'boot-1';
    die('Unexpected filesystem read');
}
function access(){return !!io.snapshot;}
function inventory(){return clone(io.radios);}
function identity(bus,rows){
    return {macAddress:'02:01:02:03:04:00',serialNumber:'LAB-R12',model:'Laptop fixture',
            osVersion:'1.0.3',radios:map(rows,r=>({band:r.band,bssid:r.bssid}))};
}
function cursor(){return {
    get:function(pkg,profile,option){
        if(pkg==='system' && option==='zonename')return 'Asia/Kuala_Lumpur';
        if(pkg==='system' && option==='hostname')return 'Lab Router';
        if(pkg==='wireless')return io.wifi[profile][option];
        die('Unexpected UCI read');
    },
    get_all:function(pkg,profile){return clone(io.wifi[profile]);},
    set:function(pkg,profile,key,value){io.wifi[profile][key]=value;return true;},
    commit:function(pkg){return pkg==='wireless';}
};}
function transaction(method,args){
    switch(method) {
        case 'changes':
            return {changes:{wireless:clone(io.changes)}};
        case 'set':
            if (io.failSet===args.section)return false;
            for (let k,v in args.values)
                if(io.wifi[args.section][k]!==v)push(io.changes,['set',args.section,k,v]);
            return {};
        case 'revert':
            io.changes=[];
            return {};
        case 'apply':
            if(args.rollback!==true || args.timeout!==90)die('Apply needs rollback');
            io.snapshot=clone(io.wifi);
            for (let row in io.changes)io.wifi[row[1]][row[2]]=row[3];
            io.changes=[];
            return {};
        case 'confirm':
            io.snapshot=null;
            return {};
        case 'rollback':
            io.wifi=io.snapshot;
            io.snapshot=null;
            return {};
        case 'reload_config':
            return {};
    }
    die('Unexpected UCI command');
}
const bus={error:()=>null,call:function(obj,method,args){
    if (obj==='session' && method==='access') return {access:!io.denied};
    if (obj==='session' && method==='get')
        return {values:{username:args.ubus_rpc_session===outsider?'other':'root'}};
    if (obj==='uci')return transaction(method,args);
    die('Unexpected ubus call');
}};
function post(endpoint,headers,payload){
    push(io.calls,clone({endpoint,headers,payload,at:time(),saved:loadStore()}));
    let r=shift(io.replies);
    if(!r)die('Unexpected gateway call');
    io.now+=r.elapsed??0;
    return clone(r);
}
"""

COMMON = r"""
let count=0;
function check(value,label){if(!value)die('Failed: '+label);count++;}
function same(a,b){return sprintf('%J',a)===sprintf('%J',b);}
const initialWifi={
    primary24:{'.type':'wifi-iface',device:'phy0-ap0',mode:'ap',ssid:'Old 2G',key:'prior-2G',encryption:'psk2'},
    primary5:{'.type':'wifi-iface',device:'phy1-ap0',mode:'ap',ssid:'Old 5G',key:'prior-5G',encryption:'sae-mixed'},
    guest:{ssid:'Original guest',key:'unchanged',encryption:'psk2'}
};
const vendorKey=io.vendor, legacy=sprintf('%043d',4), token='sw1_'+sprintf('%043d',5);
const enrollOK={status:201,body:{success:true,deviceCredential:token}};
const setupId=sprintf('%043d',6);
const loginUrl=gatewayOrigin+sprintf('%043d',7);
const authOK={status:201,body:{setupId,loginUrl,expiresIn:600,interval:5}};
const reply202={status:202,retryAfter:9,body:{status:'authorization_pending',interval:6,expiresIn:200}};
const revoked={status:401,body:{error:'invalid_device'}};
const low=pair(baseRadios[0]), high=pair(baseRadios[1]);
const n1={hotspotId:uuid(),ssid:'Cafe-ABCDEFG@Simplify',password:'Lab-Primary',radios:[low]};
const n2={hotspotId:uuid(),ssid:'Office-HJKLMNP@Simplify',password:'Lab-Second',radios:[high]};
const one={success:true,mode:'single',access:'Public',pricing:'Free',price:0,currency:'MYR',networks:[n1]};
const separate={...one,mode:'separate',networks:[n2,n1]};
const shared={...one,access:'Private',pricing:'Paid',price:2.50,
    networks:[{...n1,ssid:'家.5G-ABCDEFG@simplify',radios:[high,low]}]};
function reboot(){
    boot=uuid();
    record=loadStore();
    op=record.operation??null;
    activeSession=null;
    busy=false;
    io.snapshot=null;
    io.changes=[];
    io.failSet=null;
    recoverBoot(bus);
}
function reset(seed,replies){
    io.replies=clone(replies??[]);
    io.calls=[];
    io.saved=null;
    io.denied=false;
    io.vendor=vendorKey;
    io.radios=clone(baseRadios);
    io.wifi=clone(initialWifi);
    if(seed)saveStore({credential:seed});
    reboot();
}
function request(action,p,sid,secure){
    return dispatch(bus,{action,params:p??{},ubus_rpc_session:sid??admin},!!secure);
}
function startTest(sid){return request('auth',{},sid);}
function tick(after,sid){
    io.now+=after;
    return request('poll',{ticket:op.ticket},sid);
}
function paths(){return join(',',map(io.calls,c=>c.endpoint));}
function repeated(a,b){
    return same(a.payload,b.payload)&&same(a.headers,b.headers)&&a.endpoint===b.endpoint;
}
function privateFieldsAbsent(r){
    const txt=sprintf('%J',r);
    for(let marker in [token,legacy,vendorKey,setupId,'deviceCredential','requestId','Idempotency-Key',
                       'X-API-Key','Authorization','nonce','apiKey',n1.password,n2.password])
        if(index(txt,marker)>=0)return false;
    return true;
}

"""

DISABLED = r"""
reset(null,[]);
check(startTest().error==='gateway_disabled' && !io.saved && !length(io.calls),
      'disabled on physical routers');
check(request('hostState').error==='gateway_disabled'&&!io.saved,'no simulated social accounts on hardware');
"""

QEMU = r"""
reset(null,[]);
const google={provider:'Google',newUser:false,registered:false};
const apple={...google,provider:'Apple'};
check(request('hostState').state==='signedOut'&&startTest().error==='sign_in_required'&&!io.saved,
      'sign in before setup, no automatic enrolment on account inspection');
io.denied=true;
check(request('hostLogin',google).error==='unauthorized','router ACL needed for sample identity');
io.denied=false;
check(!request('hostLogin',{...google,newUser:true}).ok && request('hostState').state==='signedOut',
      'registration confirmation required');
check(!request('hostLogin',{...google,provider:'Unknown'}).ok &&
      !request('hostLogin',{...google,owner:'someone'}).ok,'only fictitious social profiles accepted');
let signed=request('hostLogin',{...google,newUser:true,registered:true});
check(signed.state==='idle' && signed.router.name==='Lab Router' && signed.account.provider==='Google' &&
      request('hostState',{},renewed).state==='signedOut' && !request('hostReport').ok,
      'login bound to LuCI session and no empty setup report');
let r=startTest();
check(r.ok && r.mockTicket && !r.loginUrl && !length(io.calls) &&
      index(loadStore().credential,'sw1_')===0,'mock auto-enrolment and login');
const original=request('mockDetails',{ticket:r.mockTicket});
const originalId=op.requestId, originalSetup=op.setupId, expiry=op.expires;
check(request('hostState').canContinue && !request('hostContinue',{ticket:r.mockTicket}).ok,
      'continue requires no user-supplied setup data');
const continued=request('hostContinue'),ticket=continued.mockTicket;
check(continued.ok && ticket!==r.mockTicket && op.requestId===originalId &&
      op.setupId===originalSetup && op.expires===expiry && !request('mockDetails',{ticket:r.mockTicket}).ok &&
      !request('mockSignIn',{...google,page:original.page}).ok,
      'resume one wizard, invalidating previous page without changing cloud identifiers');
const details=request('mockDetails',{ticket});
check(same(details.bands,['2.4GHz','5GHz']) && !request('mockDetails',{ticket}).ok,'single-use wizard');
const login={page:details.page,provider:'Google',newUser:true,registered:false};
check(request('mockSignIn',{...apple,page:details.page}).error==='access_denied',
      'wizard cannot choose another identity');
check(request('mockSignIn',login).error==='registration_required' && request('mockSignIn',{...login,registered:true}).ok,
      'new user must complete registration');
check(tick(5).state==='awaiting','202 while entering details');
const choices={page:details.page,mode:'separate',networks:[{bands:['5GHz'],wifiName:'Office'},{bands:['2.4GHz'],wifiName:'Cafe'}],
               country:'MY',timezone:'Asia/Kuala_Lumpur',latitude:3.1,longitude:101.2,access:'Public',pricing:'Free'};
check(request('mockCreate',choices).ok,'hosted wizard completed');
check(!request('hostState').canContinue && !request('hostContinue').mockTicket && op.ticket===ticket,
      'submitted wizard only resumes polling');
r=tick(5);
check(r.state==='pending' && r.networks[0].passwordMasked && r.networks[1].passwordMasked &&
      same(io.wifi,initialWifi) && !length(io.calls),'no external calls or automatic apply in QEMU');
const draftId=r.draftId;
check(request('hostLogout').state==='signedOut' && !request('resume').ok &&
      !request('reveal',{draftId},admin,true).ok,'logout removes all access even via protected reveal');
check(request('hostLogin',apple).state==='foreign' && !request('resume').ok &&
      !request('apply',{draftId}).ok && !request('hostReport').ok && !startTest().ok &&
      !request('reveal',{draftId},admin,true).ok && same(io.wifi,initialWifi),
      'second provider cannot read or replace pending registration');
check(request('hostLogin',google).state==='pending' && request('resume').draftId===draftId &&
      request('apply',{draftId}).state==='applying' && request('confirm',{draftId}).state==='completed',
      'returning host explicitly applies the original pending group');
const applied=clone(io.wifi);
const report=request('hostReport');
check(report.ok && report.networks[0].ssid===r.networks[0].ssid && length(report.networks)===2 &&
      length(report.transactions)===78 && report.scope==='router' && report.updatedAt===time()*1000 &&
      report.transactions[0].type==='Wi-Fi session' && report.transactions[0].earnings===0,
      'two networks, one scoped report with independent charges and usage');
check(!loadStore().operation.draft && index(sprintf('%J',loadStore()),'password')<0 &&
      index(sprintf('%J',report),'Lab-')<0 && index(sprintf('%J',report),loadStore().credential)<0 &&
      index(sprintf('%J',report),'bssid')<0 && index(sprintf('%J',report),'owner')<0,
      'summary drops all setup material, passwords and identities');
let ids={};
for(let t in report.transactions){
    check(!ids[t.id] && t.at<=time()*1000 &&
          length(filter(report.networks,n=>n.hotspotId===t.hotspotId))===1,
          'unique transaction on a local hotspot');
    ids[t.id]=true;
}
const edit={hotspotId:report.networks[0].hotspotId,access:'Private',pricing:'Paid',approved:['Sam Li','Nadia']};
for(let bad in [{hotspotId:uuid()},{approved:['Nadia','nadia']},{approved:['<script>']},
                {approved:['']},{access:'Public'},{pricing:'Other'},{price:9},{ssid:'Other'}]){
    check(!request('hostPolicy',{...edit,...bad}).ok,'reject invalid policy without writing');
}
const policy=request('hostPolicy',edit);
check(policy.ok && same(policy.networks[0].approved,edit.approved) &&
      policy.networks[0].access==='Private' && policy.networks[0].price===2.50 &&
      policy.networks[1].access==='Public' && same(io.wifi,applied) &&
      same(request('hostReport').transactions,report.transactions),
      'policy applies only to selected hotspot and cannot alter local radios or historical earnings');
check(!request('hostReport',{hotspotId:edit.hotspotId}).ok && !request('hostReport',{router:'other'}).ok,
      'request cannot select a foreign device or hotspot');
check(request('hostLogin',google,outsider).state==='foreign' && !request('hostReport',{},outsider).ok,
      'different LuCI principal cannot use the matching social identity');
check(request('hostLogin',apple).state==='foreign' && !request('hostReport').ok &&
      !request('hostPolicy',edit).ok && !length(request('hostState').networks) &&
      !startTest().ok,'no activity or policy edits after account switch');
reboot();
check(request('hostState').state==='signedOut' && !request('hostReport').ok &&
      request('hostLogin',google,renewed).state==='completed' &&
      same(request('hostReport',{},renewed).networks,policy.networks) && !length(io.calls),
      'after reboot require fresh sign-in, preserve registration and policy');
const current=loadStore();
delete current.operation.provider;
delete current.operation.summary;
saveStore(current);
check(request('hostLogin',apple).state==='foreign' && request('hostLogin',google).state==='completed' &&
      request('hostReport').balance===null && !length(request('hostReport').transactions) &&
      !startTest().ok,'legacy lab state cannot be claimed by first login or create duplicate registration');
reset(null,[]);
request('hostLogin',google);
const singleStart=startTest();
const singlePage=request('mockDetails',{ticket:singleStart.mockTicket}).page;
request('mockSignIn',{...google,page:singlePage});
check(request('mockCreate',{...choices,page:singlePage,mode:'single',access:'Private',pricing:'Paid',
      networks:[{bands:['2.4GHz','5GHz'],wifiName:'Shared'}]}).ok,'shared network simulated onboarding');
const id=tick(5).draftId;
check(request('apply',{draftId:id}).ok && request('confirm',{draftId:id}).ok,'shared network applied');
const sharedReport=request('hostReport');
check(length(sharedReport.networks)===1 && length(sharedReport.networks[0].bands)===2 &&
      length(sharedReport.transactions)===39 && sharedReport.transactions[0].status==='Pending' &&
      sharedReport.transactions[1].earnings===1.98 && sharedReport.transactions[1].giga===0.2 &&
      sharedReport.transactions[1].mb===1101 && !length(io.calls),
      'one hotspot on two bands generates one activity series, including pending earnings');
const otherId=sharedReport.networks[0].hotspotId;
check(same(report.account,sharedReport.account) && otherId!==edit.hotspotId && !request('hostPolicy',edit).ok &&
      !length(filter(sharedReport.transactions,t=>t.hotspotId!==otherId)),
      'same account on second router never includes transactions or accepts editing the other router');
reset(null,[]);
request('hostLogin',apple);
const startApple=startTest();
const applePage=request('mockDetails',{ticket:startApple.mockTicket}).page;
request('mockSignIn',{...apple,page:applePage});
request('mockCreate',{...choices,page:applePage});
const appleDraft=tick(5);
check(appleDraft.state==='pending' && request('hostLogin',google).state==='foreign' &&
      request('hostLogin',apple).state==='pending' && request('apply',{draftId:appleDraft.draftId}).ok &&
      request('confirm',{draftId:appleDraft.draftId}).ok,
      'non-default account owns the draft and confirmation');
reboot();
check(request('hostLogin',google).state==='foreign' && !request('hostReport').ok &&
      request('hostLogin',apple).state==='completed' && request('hostReport').ok,
      'provider ownership survives completion and reboot');
"""

TESTS = r"""
// Start on an unprovisioned router, lose three different replies and reboot in
// each stage. Retries must preserve operation identity, never replay /auth to poll.
reset(null,[{status:503,elapsed:2,retryAfter:13},{...enrollOK,status:200},
            {status:429,retryAfter:8},authOK,reply202,{status:0},{status:200,body:separate}]);
io.denied=true;
check(!startTest().ok && !length(io.calls),'local ACL required');
io.denied=false;
for(let injected in [{radios:[high]},{key:vendorKey},{flow:'radio-v1'},{callbackOrigin:'https://example.invalid'}])
    check(!request('auth',injected).ok && !length(io.calls),'no browser-supplied setup data');
let r=startTest();
check(r.error==='enrollment_pending' && r.retryAfter===13,'enrolment retry delay');
let first=io.calls[0];
check(paths()==='enroll' && exact(first.headers,['Idempotency-Key','X-API-Key','Content-Type']) &&
      first.headers['X-API-Key']===vendorKey && exact(first.payload,['macAddress','serialNumber','model','osVersion','radios','nonce']) &&
      same(first.payload.radios,[low,high]),'vendor-only automatic enrolment and no phantom 6 GHz');
check(first.saved.pending.requestId===first.headers['Idempotency-Key'] &&
      same(first.saved.pending.payload,first.payload),'claim persisted before transmission');
reboot();
io.now+=12;
check(startTest().retryAfter===1 && length(io.calls)===1,'backoff survives reboot');
io.now++;
r=startTest();
check(r.error==='auth_pending' && r.retryAfter===8 && repeated(io.calls[0],io.calls[1]),'same claim after restart');
const auth=io.calls[2];
check(auth.endpoint==='auth' && auth.saved.credential===token && !auth.saved.pending &&
      auth.saved.operation.requestId===auth.headers['Idempotency-Key'] &&
      auth.headers['Idempotency-Key']!==first.headers['Idempotency-Key'],'credential and new setup ID durable before auth');
check(exact(auth.headers,['Content-Type','Idempotency-Key','Authorization']) &&
      auth.headers.Authorization==='Bearer '+token && exact(auth.payload,['flow','osVersion','timezone','radios']) &&
      auth.payload.flow==='radio-v1' && auth.payload.osVersion==='1.0.3' &&
      auth.payload.timezone==='Asia/Kuala_Lumpur' && same(auth.payload.radios,[low,high]),'device-only auth shape');
reboot();
io.vendor=null;
io.now+=7;
check(!startTest(outsider).ok && length(io.calls)===3,'different owner cannot resume');
check(startTest(renewed).retryAfter===1 && length(io.calls)===3,'auth backoff survives reboot');
io.now++;
r=startTest(renewed);
check(r.ok && r.loginUrl===loginUrl && privateFieldsAbsent(r) && repeated(auth,io.calls[3]),'repeat auth with original UUID and body');
check(!startTest(renewed).ok && length(io.calls)===4,'single active operation');
check(tick(4,renewed).retryAfter===1 && length(io.calls)===4,'five-second minimum');
r=tick(1,renewed);
const firstPoll=io.calls[4];
check(r.state==='awaiting' && r.expiresIn===200 && r.retryAfter===9 && privateFieldsAbsent(r),'pending covers wizard with shorter expiry');
check(same(firstPoll.headers,auth.headers) && same(firstPoll.payload,{setupId}) &&
      firstPoll.saved.operation.uncertain===true,'same bearer and UUID, only setup ID, durable pre-send marker');
check(tick(8,renewed).retryAfter===1 && length(io.calls)===5,'honour polling Retry-After');
r=tick(1,renewed);
check(r.state==='awaiting' && r.retryAfter===6 && repeated(firstPoll,io.calls[5]),'lost response retries after server interval');
check(!request('discard',{ticket:op.ticket},renewed).ok,'cannot discard possibly successful registration');
reboot();
io.radios=[baseRadios[1],baseRadios[0]];
r=tick(6,admin);
check(paths()==='enroll,enroll,auth,auth,hotspots,hotspots,hotspots' &&
      repeated(firstPoll,io.calls[6]),'only replay poll after lost success and reboot');
check(r.ok && r.state==='pending' && r.mode==='separate' && privateFieldsAbsent(r) &&
      r.networks[0].passwordMasked && r.networks[1].passwordMasked,'HTTP review masks all credentials');
check(r.networks[0].radios[0].profile==='primary5' && r.networks[0].radios[0].previousSsid==='Old 5G' &&
      r.networks[1].radios[0].profile==='primary24','shuffled networks resolve by band and BSSID');
check(same(io.wifi,initialWifi) && loadStore().operation.draft.networks[0].password===n2.password,
      'one protected group, no automatic apply');
const draftId=r.draftId;
reboot();
check(request('resume').draftId===draftId && !startTest().ok && length(io.calls)===7,'resume draft without re-registration');
check(!request('reveal',{draftId}).ok && request('reveal',{draftId},admin,true).networks[1].password===n1.password,
      'secure review only');
io.radios[0]={...io.radios[0],bssid:'02:01:02:03:04:91'};
check(request('resume').error==='mapping_changed' && same(io.wifi,initialWifi),'check mapping before review');
io.radios=clone(baseRadios);
check(request('resume').draftId===draftId && length(io.calls)===7,'reuse draft when mapping restored');
check(!request('apply',{draftId,key:'browser input'}).ok && same(io.wifi,initialWifi),
      'local browser supplies the draft ID only');
io.failSet='primary24';
check(request('apply',{draftId}).error==='verification_failed' && !length(io.changes) &&
      same(io.wifi,initialWifi),'second-radio staging failure reverts the entire staged group');
io.failSet=null;
io.changes=[['set','guest','ssid','Manual edit']];
check(request('apply',{draftId}).error==='busy' && length(io.changes)===1,'never overwrite an unrelated manual edit');
io.changes=[];
check(request('apply',{draftId}).state==='applying' && io.wifi.primary24.key===n1.password &&
      io.wifi.primary5.key===n2.password && same(io.wifi.guest,initialWifi.guest),'apply all selected APs only on request');
io.wifi.primary24.key='verification failure';
check(request('confirm',{draftId}).error==='rolled_back' && same(io.wifi,initialWifi) &&
      request('resume').draftId===draftId,'failed group verification retains original draft');
check(request('apply',{draftId}).state==='applying','reattempt local apply');
reboot();
check(same(io.wifi,initialWifi) && request('resume').draftId===draftId,'restore tentative group after reboot');
check(request('apply',{draftId}).state==='applying','recovery apply');
io.now+=91;
check(request('state').state==='pending' && same(io.wifi,initialWifi),'confirmation timeout rolls back group');
check(request('apply',{draftId}).state==='applying' && request('confirm',{draftId}).state==='completed',
      'verify and explicitly confirm the group');
reboot();
check(request('state').state==='completed' && !startTest().ok && length(io.calls)===7 &&
      !loadStore().operation.draft,'no re-registration after any local failure or completed apply');

// A previously provisioned router never uses a vendor key, even on an error.
reset(legacy,[authOK,{status:201,body:shared}]);
io.vendor=null;
check(startTest().ok && paths()==='auth' && io.calls[0].headers.Authorization==='Bearer '+legacy,
      'existing legacy credential independent of vendor key');
r=tick(5);
check(r.mode==='single' && r.networks[0].radios[0].profile==='primary5' &&
      r.networks[0].radios[1].profile==='primary24' && privateFieldsAbsent(r),'shared credentials, shuffled radios');
check(request('apply',{draftId:r.draftId}).state==='applying' &&
      io.wifi.primary24.key===io.wifi.primary5.key && io.wifi.primary24.ssid===io.wifi.primary5.ssid,
      'one shared SSID and password');
check(request('rollback',{draftId:r.draftId}).state==='pending' && same(io.wifi,initialWifi),'explicit rollback');

reset(token,[authOK,{status:201,body:one}]);
startTest();
io.radios[1].bssid='02:01:02:03:04:99';
check(tick(5).error==='mapping_changed' && paths()==='auth','mapping change blocks poll');
io.radios=clone(baseRadios);
r=tick(0);
check(r.networks[0].radios[0].profile==='primary24' && request('apply',{draftId:r.draftId}).ok &&
      same(io.wifi.primary5,initialWifi.primary5) && same(io.wifi.guest,initialWifi.guest),'one band preserves other APs');
check(request('confirm',{draftId:r.draftId}).ok && !startTest().ok && paths()==='auth,hotspots',
      'a subset reserves the entire router');

for(let phase in ['auth','poll']){
    reset(token,phase==='auth'?[revoked]:[authOK,revoked]);
    r=startTest();
    if(phase==='poll')r=tick(5);
    check(r.error==='invalid_device' && loadStore().hold==='invalid_device','revocation during '+phase);
    reboot();
    check(startTest().error==='invalid_device' && paths()===(phase==='auth'?'auth':'auth,hotspots'),
          'never re-enrol a revoked device');
}
reset(token,[authOK]);
startTest();
check(request('discard',{ticket:op.ticket}).state==='idle' && !loadStore().operation &&
      loadStore().credential===token && same(io.wifi,initialWifi),'cancel before completion keeps credential');
reset(token,[authOK]);
startTest();
check(tick(600).error==='sign_in_required' && paths()==='auth','never poll after expiry');
reset(token,[authOK,{status:503,retryAfter:60}]);
startTest();
check(tick(5).retryAfter===60 && tick(595).error==='recovery_required' && !startTest().ok &&
      paths()==='auth,hotspots','unknown outcome at expiry requires operator recovery');
reset(token,[authOK,{status:503},{status:502},{status:504},{status:429}]);
startTest();
check(tick(5).retryAfter===5 && tick(5).retryAfter===10 && tick(10).retryAfter===20 &&
      tick(20).error==='recovery_required' && length(io.calls)===5,'bounded hotspot retry schedule');
reset(token,[{...authOK,body:{...authOK.body,loginUrl:loginUrl+'&return=other'}}]);
check(startTest().error==='invalid_gateway_response' && !startTest().ok && paths()==='auth',
      'reject extra login parameters and refuse silent retry');
for(let bad in [
    {...one,mode:'unknown'},
    {...one,networks:[{...n1,radios:[{...low,bssid:high.bssid}]}]},
    {...one,networks:[{...n1,radios:[{band:'6GHz',bssid:'02:01:02:03:04:12'}]}]},
    {...one,networks:[{...n1,radios:[low,low]}]},
    {...separate,networks:[n1,{...n2,hotspotId:n1.hotspotId}]},
    {...separate,networks:[n1,{...n2,ssid:n1.ssid}]},
    {...separate,networks:[n1,{...n2,password:n1.password}]},
    {...separate,networks:[n1,{...n2,password:'short'}]},
    {...one,price:1}
]){
    reset(token,[authOK,{status:201,body:bad}]);
    startTest();
    check(tick(5).error==='invalid_gateway_response' && !loadStore().operation.draft &&
          same(io.wifi,initialWifi),'reject entire group on malformed or ambiguous targets');
}
const incompatible={...high,bssid:'02:01:02:03:05:11'};
reset(token,[authOK,{status:201,body:{...one,networks:[{...n1,radios:[low,incompatible]}]}}]);
io.radios[1].bssid=incompatible.bssid;
startTest();
check(tick(5).error==='invalid_gateway_response' && !loadStore().operation.draft,
      'incompatible fifth octets never silently split a shared hotspot');
"""

def main():
    src = (SERVICE / 'registration.uc').read_text()
    # Replace the imported environment and server startup. Keep the dispatcher,
    # lifecycle, validation and transaction logic intact.
    logic = src[src.index("const boot="):src.index("loop.init();")]
    logic = logic.replace("const boot=", "let boot=", 1)
    store = enrollment()
    for chunk in [logic, store]:
        if any(word in chunk for word in ('import ', 'require(', 'system(')):
            raise ValueError('Unmocked dependency in isolated harness')
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root / 'enrollment.uc').write_text(store)
        (root / 'mock-host.uc').write_text((SERVICE / 'mock-host.uc').read_text())
        for scenario, tests in [('disabled', DISABLED), ('qemu', QEMU), ('scripted', TESTS)]:
            isolated = DOUBLE.replace("'use strict';", f"'use strict';\nconst scenario='{scenario}';")
            script = isolated + logic + COMMON + tests + "\nprint(count,' checks passed');"
            (root / 'run.uc').write_text(script)
            result = subprocess.run([UCODE, 'run.uc'], cwd=root, capture_output=True, text=True, timeout=10)
            if result.returncode or result.stderr or not result.stdout.endswith('checks passed'):
                raise RuntimeError(result.stderr or 'Registration harness did not finish cleanly')
            print('Native registration', scenario, result.stdout.replace('1 checks passed', '1 check passed'))


if __name__ == '__main__':
    main()
