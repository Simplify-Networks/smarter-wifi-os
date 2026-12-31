// node --test tests/registration-luci.cjs with jsdom 26. Exercise the actual LuCI
// editor, registration RPC adapter and checked UCI adapter with local doubles.
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const read=file=>fs.readFileSync(path.join(__dirname,'../files/www/luci-static',file),'utf8');
const ticket='t'.repeat(43);
const draftId='44444444-5678-4234-8234-123456789012';
const radios=[
  {profile:'ap0',band:'2.4GHz',bssid:'02:11:22:33:AB:10'},
  {profile:'ap1',band:'5GHz',bssid:'02:11:22:33:AB:11'}
];
const pair={ssid:'Home-ABCDEFG@simplify',password:' Example! 2 ',hotspotId:'12345678-1234-4234-8234-123456789012'};
const pair5={ssid:'Home5-BCDEFGH@simplify',password:'Sample-five',hotspotId:'22345678-1234-4234-8234-123456789012'};
const wait=()=>new Promise(resolve=>setTimeout(resolve,5));
function draft(mode){
  const separate=mode==='separate';
  return {ok:true,state:'pending',draftId,mode:separate?'separate':'single',
    pricing:'Paid',access:'Private',currency:'MYR',price:2.5,
    networks:separate?[{...pair5,radios:[radios[1]]},{...pair,radios:[radios[0]]}]:
      [{...pair,radios:mode==='one'?[radios[0]]:[radios[1],radios[0]]}]};
}
// The controller tests exercise both production host handoff and the isolated
// fallback launcher. Only the full shell fixture navigates back after Keep.
async function fixture(t,mode='ready',handoff){
  const http=mode.startsWith('http');
  const host=handoff?'<a data-view="host" href="/cgi-bin/luci/admin/simplify/host">Your Smarter WiFi</a>':'';
  const dom=new JSDOM(`<div class="shell"><nav id="nav"><div class="navset"><div class="eyebrow">Smarter WiFi</div><a data-view="support">Ask Claudia</a>${host}</div><button id="signout"></button></nav>
    <main id="maincontent" class="work" data-page="wifi"><div class="toolbar"><button data-act="menu"></button></div>
    <button id="refresh"></button><span id="state"></span><span id="updated"></span>
    <p id="data-error"></p><div id="wifi"></div></main></div>
    <dialog id="details"></dialog><div id="toast"></div>`,
    {url:handoff?.wifi||(mode==='http-remote'?'http://router.invalid/':http?'http://192.168.1.1/':'https://router.invalid/cgi-bin/luci/admin/simplify/wifi'+(mode==='managed'?'#registration-entry':'')),
      runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document,$=id=>d.getElementById(id);
  const x={network:[],requests:[],changes:[],applies:[],kept:0,rollbacks:0,links:0,record:'idle',
    calls:[],created:false,targets:structuredClone(radios),staged:{},opens:0,result:draft(mode.replace(/^http-/,'')),
    sid:mode==='http-anonymous'?'0'.repeat(32):'fixture-session',replies:[],reveals:[],modules:[]};
  if(mode==='http-reboot')x.record='applying';
  if(mode==='http-resume'||mode==='resume')x.record='pending';
  if(mode==='http-awaiting')x.record='awaiting';
  if(mode==='managed')x.record='completed';
  const blocked=()=>{x.network.push('unexpected browser network request');throw Error('Offline test')};
  w.fetch=w.XMLHttpRequest=w.WebSocket=w.EventSource=blocked;
  const timers=[];
  const later=w.setTimeout.bind(w),cancel=w.clearTimeout.bind(w);
  let now=handoff?.now??Date.now();
  w.Date.now=()=>now;
  w.setTimeout=(fn,ms,...args)=>{
    if(ms>=5000){
      const timer={fn,ms,at:now+ms};timers.push(timer);return timer;
    }
    return later(fn,ms,...args);
  };
  w.clearTimeout=h=>{if(timers.includes(h))h.cancelled=true;else cancel(h)};
  x.next=()=>timers.filter(t=>!t.cancelled).sort((a,b)=>a.at-b.at)[0];
  x.tick=ms=>{
    const next=x.next();
    assert.equal(next?.ms,ms);next.cancelled=true;now=next.at;next.fn();
  };
  w.open=url=>{
    x.opens++;
    x.popupOpenedBeforeAuth=!x.requests.includes('auth');
    if(mode==='blocked'||mode==='http-blocked')return null;
    const popup={closed:false,opener:w,close(){popup.closed=true},location:{replace(value){
      x.links++;
      x.isolated=popup.opener===null;
      x.destination=value;
    }}};
    x.blank=url;
    return popup;
  };
  w.TextEncoder=TextEncoder;
  w.matchMedia=()=>({matches:false,addEventListener(){}});
  w.requestAnimationFrame=fn=>w.setTimeout(fn,0);
  w.HTMLElement.prototype.scrollIntoView=function(){x.scrolled=this};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
  t.after(()=>{dom.window.close();assert.deepEqual(x.network,[])});
  const radio={'.type':'wifi-device',type:'mac80211',band:'2g',channel:'6'};
  const main={'.type':'wifi-iface',mode:'ap',device:'radio0',ssid:'Home',encryption:'psk2',key:'fixture-original'};
  const baseline={radio0:radio,ap0:main,radio1:{...radio,band:'5g',channel:'36'},
    ap1:{...main,device:'radio1',ssid:'Other'},smo_guest:{...main,ssid:'Guest'}};
  if(mode==='linked')baseline.radio0.smart_connect=baseline.ap1.band_steering='1';
  x.config=structuredClone(baseline);
  let previous;
  const applying=()=>({ok:true,state:'applying',draftId,timeout:90,expiresIn:mode==='http-reboot'?47:90});
  const draftReply=()=>{
    const result=structuredClone(x.result);
    if(http||mode.startsWith('tls-'))for(const net of result.networks){
      delete net.password;
      net.passwordMasked=true;
      for(const r of net.radios)r.previousSsid=baseline[r.profile]?.ssid;
    }
    return result;
  };
  let activeTicket=ticket;
  const service=(action,params)=>{
    x.requests.push(action);
    if(mode==='unavailable')throw Error('unsupported RPC');
    const expected={state:[],auth:[],hostContinue:[],discard:['ticket'],poll:['ticket'],resume:[],kept:['draftId'],
      apply:['draftId'],confirm:['draftId'],rollback:['draftId']};
    // No account details, radio identifiers, names, prices, codes or passwords
    // may be supplied by the router page for any registration action.
    if(!expected[action]||JSON.stringify(Object.keys(params).sort())!==JSON.stringify(expected[action]))return blocked();
    if(action==='state'){
      if(x.record==='applying')return applying();
      if(x.record==='awaiting')return {ok:true,state:x.record,ticket:activeTicket,interval:5,expiresIn:158};
      return {ok:true,state:x.record};
    }
    if(action==='hostContinue'&&x.record==='awaiting'){
      activeTicket='r'.repeat(43);
      return {ok:true,state:x.record,mockTicket:activeTicket,interval:5,expiresIn:158};
    }
    if(action==='auth'){
      if(!['idle','starting'].includes(x.record))return blocked();
      if(x.authError)return {ok:false,error:x.authError};
      if(mode==='http-enrol'){
        const n=x.requests.filter(a=>a==='auth').length;
        x.record='starting';
        if(n<=2)return {ok:false,error:n===1?'enrollment_pending':'auth_pending',retryAfter:8};
      }
      x.record='awaiting';
      if(mode==='http-other-device')return {ok:true,ticket,loginUrl:'https://register.simplify.network/os/v1/login?ticket='+ticket,interval:5,expiresIn:600};
      return {ok:true,mockTicket:ticket,interval:5,expiresIn:600};
    }
    if(action==='discard'){
      if(params.ticket!==activeTicket||x.record!=='awaiting')return blocked();
      x.record='idle';return {ok:true,state:'idle'};
    }
    if(action==='poll'){
      if(params.ticket!==activeTicket)return blocked();
      if(mode==='slow')return new Promise(resolve=>{x.release=()=>resolve(structuredClone(x.result))});
      if(mode==='retry'&&x.requests.filter(a=>a==='poll').length===1)return {ok:false,error:'rate_limited',retryAfter:8};
      if(mode==='expiry')return {ok:true,state:'awaiting',interval:7,retryAfter:9,expiresIn:6};
      if(!x.created)return {ok:true,state:'awaiting',interval:7,retryAfter:9,expiresIn:580};
      if(mode==='denied'||mode==='unpriced'){
        x.record='idle';
        return {ok:false,error:mode==='denied'?'access_denied':'pricing_unavailable'};
      }
      x.record='pending';
      return draftReply();
    }
    if(action==='resume'&&x.record==='pending')return draftReply();
    if(action==='apply'&&x.record==='pending'&&params.draftId===draftId){
      if(x.failStage)return {ok:false,error:'mapping_changed'};
      previous=structuredClone(x.config);
      for(const item of x.result.networks)for(const radio of item.radios)
        Object.assign(x.config[radio.profile],{ssid:item.ssid,key:item.password});
      x.applies.push({seconds:90,checked:true});
      x.record='applying';
      return applying();
    }
    if((action==='confirm'||action==='rollback')&&x.record==='applying'&&params.draftId===draftId){
      if(action==='rollback'||x.failVerify){
        x.record='pending';
        x.config=previous||structuredClone(baseline);
        x.rollbacks++;
        if(x.failVerify)return {ok:false,error:'verification_failed'};
      }else{
        x.record='completed';
        x.kept++;
      }
      return {ok:true,state:x.record};
    }
    if(action==='kept'){
      if(x.kept!==1||params.draftId!==draftId)return blocked();
      x.record='completed';
      return {ok:true,state:'completed'};
    }
    return blocked();
  };
  const methods={
    'simplify.registration.call':service,
    'session.access':()=>({access:true}),
    'iwinfo.devices':()=>({devices:['phy1-ap0','phy0-ap0']}),
    'iwinfo.phyname':id=>({phyname:'phy'+id.slice(-1)}),
    'iwinfo.freqlist':()=>({results:[{channel:6,band:2},{channel:11,band:2},{channel:36,band:5}]}),
    'iwinfo.info':device=>{
      const i=Number(device[3]);
      return {mode:'Master',phy:'phy'+i,bssid:x.targets[i].bssid,
        ssid:x.config['ap'+i].ssid,frequency:i===0?2437:5180};
    },
    'iwinfo.assoclist':()=>({results:[]}),
    'luci-rpc.getWirelessDevices':()=>({
      radio0:{up:true,interfaces:[{section:'ap0',ifname:'phy0-ap0'}]},
      radio1:{up:true,interfaces:[{section:'ap1',ifname:'phy1-ap0'}]}
    }),
    'network.device.status':()=>({present:true,up:true,carrier:true}),
    'uci.get':()=>({values:structuredClone(x.config)}),
    'uci.changes':()=>({changes:structuredClone(x.staged)}),
    'uci.set':(config,id,values)=>{
      if(x.failStage&&x.changes.length===1)throw Error('Simulated staging failure');
      x.changes.push([config,id,Object.keys(values).sort()]);
      for(const [key,value] of Object.entries(values))(x.staged[config]??=[]).push(['set',id,key,value]);
      return 0;
    },
    'uci.revert':cfg=>{delete x.staged[cfg];return 0},
    'uci.apply':(seconds,checked)=>{
      x.applies.push({seconds,checked});
      previous=structuredClone(x.config);
      for(const [,id,key,value] of x.staged.wireless)if(x.skip!==id)x.config[id][key]=value;
      x.staged={};
      return 0;
    },
    'uci.confirm':()=>{x.kept++;return 0},
    'uci.rollback':()=>{x.config=previous;x.rollbacks++;return 0}
  };
  const rpc={getSessionID:()=>x.sid,declare:({object,method})=>async(...args)=>{
    const name=object+'.'+method;
    x.calls.push(name);
    const fn=methods[name];
    const response=await (fn?fn(...args):blocked());
    if(name==='simplify.registration.call')x.replies.push(response);
    return response;
  }};
  const L=w.L={loaded:true,env:{apply_rollback:95,token:'test-csrf'},hasSystemFeature:()=>true,
    url:(...path)=>'/cgi-bin/luci/'+path.join('/')};
  const fetch=async (url,options)=>{
    if(http||!mode.startsWith('tls-'))return blocked();
    x.reveals.push({url,...options,body:Object.fromEntries(options.body)});
    return {ok:mode!=='tls-denied',json:()=>({...structuredClone(x.result),draftId:mode==='tls-wrong-id'?'0'.repeat(32):draftId})};
  };
  const adapters={};
  for(const name of ['wifi','registration']){
    const factory=new Function('baseclass','rpc','L','location','fetch',read('resources/simplify/'+name+'.js'));
    adapters['simplify.'+name]=factory({extend:x=>x},rpc,L,w.location,fetch);
  }
  L.require=async id=>{x.modules.push(id);return adapters[id]||blocked()};
  const scripts=['assets/icons','segments','shell','registration-ui','wifi'].map(f=>read('simplify/'+f+'.js')).join('\n');
  if(handoff){
    for(const [key,value] of Object.entries(handoff.storage))w.sessionStorage.setItem(key,value);
    x.visited=[];x.portals=[];
    w.YourWifi={portal(value){
      x.portals.push(value);
      const dialog=d.createElement('dialog');
      dialog.className='sw-portal';d.body.append(dialog);dialog.showModal();
      return dialog;
    }};
    w.testLocation={protocol:w.location.protocol,href:w.location.href,hash:w.location.hash,assign:url=>x.visited.push(url)};
    w.eval('(function(location){'+scripts+'\n})(window.testLocation)');
  }else w.eval(scripts);
  const click=id=>$(id).click();
  const fill=(id,value)=>{$(id).value=value;$(id).dispatchEvent(new w.Event('input',{bubbles:true}))};
  const until=async fn=>{for(let i=0;i<250;i++){if(fn())return;await wait()}assert.fail('Timed out waiting for a simulated UI transition')};
  const ready=()=>until(()=>$('reg-open')?.disabled===false);
  const start=async()=>{
    click('reg-open');
    await until(()=>$('reg-cancel'));
    assert.equal(x.requests.filter(a=>a==='auth').length,1);
    assert.equal(x.requests.includes('poll'),false);
    assert.match($('registration-entry').textContent,/Waiting for Smarter WiFi setup/i);
    assert.equal(d.querySelector('#reg-name,#reg-code,#reg-access,#reg-pricing,#reg-consent,#reg-lat,#reg-lon,#Google,#mobile'),null);
    assert.equal(x.changes.length,0);
  };
  const submit=async()=>{await start();x.created=true;x.tick(5000)};
  const register=async()=>{await submit();await until(()=>$('reg-apply'))};
  const resume=async()=>{await ready();click('reg-open');await until(()=>$('reg-apply'))};
  await until(()=>mode==='linked'?$('registration-entry')?.hidden===false:$('reg-open')?.dataset.setupState);
  return Object.assign(x,{$,click,fill,until,ready,start,submit,register,resume,baseline,document:d});
}

for(const mode of ['ready','unavailable'])test('manual editor makes no gateway calls with local service '+mode,async t=>{
  const x=await fixture(t,mode);
  if(mode==='unavailable')assert.match(x.$('registration-entry').textContent,/provision/);
  x.fill('ssid','Manual');x.click('review');x.click('apply');
  await x.until(()=>x.$('keep'));x.click('keep');
  await x.until(()=>x.$('ssid')?.value==='Manual'&&!x.$('details').open);
  assert.equal(x.config.ap0.ssid,'Manual');
  assert.ok(x.config.ap0.key===x.baseline.ap0.key&&x.requests.every(a=>a==='state'));
  assert.equal(x.kept,1);
});

test('the Wi-Fi editor has no visible create action and its fallback launcher isolates the popup',async t=>{
  const x=await fixture(t),{$,document}=x;
  assert.equal(document.querySelectorAll('#reg-open').length,1);
  assert.equal($('reg-open').hidden,true);
  assert.ok(!$('wireless').contains($('reg-open')));
  assert.ok($('registration-entry').hidden);
  assert.equal(document.querySelector('#nav #reg-open'),null);
  await x.start();
  assert.equal(x.opens,1);assert.equal(x.links,1);
  assert.ok(x.isolated&&x.popupOpenedBeforeAuth&&x.blank==='about:blank');
  assert.ok(x.destination===x.document.location.href+'#mock-setup='+ticket);
  assert.equal(JSON.stringify(x.document.defaultView.localStorage).includes(ticket),false);
  assert.equal(JSON.stringify(x.document.defaultView.sessionStorage).includes(ticket),false);
});

test('pending registration, mobile checks and selection share one auth and honor Retry-After',async t=>{
  const x=await fixture(t);
  await x.start();x.tick(5000);await wait();
  for(let step=0;step<2;step++){
    assert.equal(x.$('reg-apply'),null);
    assert.equal(x.changes.length,0);
    assert.equal(x.$('ssid').value,'Home');
    if(step===1)x.created=true;
    x.tick(9000);await wait();
  }
  await x.until(()=>x.$('reg-apply'));
  assert.deepEqual(x.requests.filter(a=>a!=='state'),['auth','poll','poll','poll']);
  assert.equal(x.$('reg-apply').textContent.trim(),'Save & Apply');
  assert.equal(x.applies.length,0);
  assert.ok(!x.next());
});

test('setup does not erase manual edits made while waiting for the hosted page',async t=>{
  const x=await fixture(t),{$,click,fill,document}=x;
  await x.start();
  click('enabled');click('broadcast');fill('channel','11');
  document.querySelector('[data-segment="security"] button[value="sae"]').click();
  fill('new-key','fictional-draft');click('reveal');
  x.created=true;x.tick(5000);
  await x.until(()=>!$('reg-open').disabled||$('reg-later'));
  if($('reg-later'))click('reg-later');
  assert.ok(!$('enabled').checked&&!$('broadcast').checked&&$('channel').value==='11'&&$('security').value==='sae');
  assert.ok(!$('ssid').readOnly&&!$('new-key').readOnly&&$('new-key').value==='fictional-draft');
  assert.ok(!$('review').disabled&&$('ssid').value==='Home');
  assert.match($('reg-open').textContent,/Resume/i);
  assert.equal(x.changes.length,0);
  assert.ok(JSON.stringify(x.config)===JSON.stringify(x.baseline));
});
test('the inline generated editor locks returned pairs, dismissing restores the previous configuration',async t=>{
  const x=await fixture(t),{$,click,fill,register,document}=x;
  await register();
  assert.ok($('ssid').readOnly&&$('new-key').readOnly&&$('new-key').type==='password');
  assert.ok($('ssid').value===pair.ssid&&$('new-key').value===pair.password);
  assert.ok($('enabled').checked&&$('broadcast').checked&&$('channel').value==='6'&&$('security').value==='psk2');
  assert.equal(document.querySelector('[data-segment="security"] button:enabled'),null);
  $('wireless').requestSubmit();
  assert.equal($('apply'),null);
  click('reg-later');
  assert.ok($('enabled').checked&&$('broadcast').checked&&$('channel').value==='6'&&$('security').value==='psk2');
  assert.ok(!$('ssid').readOnly&&!$('new-key').readOnly&&$('new-key').value==='');
  assert.ok($('review').disabled&&$('ssid').value==='Home');
  assert.match($('reg-open').textContent,/Resume/i);
  assert.equal(x.changes.length,0);
  assert.ok(JSON.stringify(x.config)===JSON.stringify(x.baseline));
});

for(const mode of ['shared','http-shared'])test(mode+' Review scrolls to the existing draft without requesting or applying it again',async t=>{
  const x=await fixture(t,mode);
  await x.register();
  const before=x.requests.slice(),field=x.$(mode==='shared'?'ssid':'reg-ssid-0');
  assert.equal(x.$('reg-open').disabled,false);
  assert.equal(x.$('reg-open').getAttribute('aria-label'),'Review Smarter WiFi');
  x.document.querySelector('.shell').classList.add('menushown');
  x.document.querySelector('.work').inert=true;
  x.click('reg-open');
  assert.ok(!x.document.querySelector('.shell').classList.contains('menushown'));
  assert.equal(x.document.querySelector('.work').inert,false);
  assert.equal(x.document.activeElement,field);
  assert.equal(x.scrolled,field);
  assert.deepEqual(x.requests,before);
  assert.equal(x.applies.length,0);
  assert.equal(x.opens,1);
  assert.equal(x.record,'pending');
  if(mode==='http-shared')verifyHttpBoundary(x);
});

test('management deep link focuses status and keeps unsaved local edits intact',async t=>{
  const x=await fixture(t,'managed');
  assert.equal(x.document.activeElement,x.$('reg-status'));
  x.fill('ssid','Local draft');
  x.click('reg-open');x.click('reg-settings');
  assert.equal(x.document.activeElement,x.$('choose-ap'));
  assert.equal(x.$('ssid').value,'Local draft');
  assert.deepEqual(x.requests,['state']);
  assert.equal(x.applies.length+x.opens,0);
});

for(const mode of ['one','shared','separate'])test(mode+' group is applied once, undone and resumed without registering again',async t=>{
  const x=await fixture(t,mode);
  await x.register();
  assert.equal(x.changes.length,0);
  assert.ok(x.$('ssid').value===pair.ssid&&x.$('new-key').value===pair.password);
  x.click('reg-apply');await x.until(()=>x.$('rollback'));
  assert.deepEqual(x.applies,[{seconds:95,checked:true}]);
  assert.ok(x.requests.includes('resume'));
  assert.equal(x.changes.length,mode==='one'?1:2);
  assert.ok(x.changes.every(([pkg,id,keys])=>pkg==='wireless'&&keys.join(',')==='key,ssid'));
  const expected=structuredClone(x.baseline);
  for(const item of x.result.networks)for(const radio of item.radios)
    Object.assign(expected[radio.profile],{ssid:item.ssid,key:item.password});
  assert.ok(JSON.stringify(x.config)===JSON.stringify(expected));
  assert.equal(x.record,'pending');
  x.click('rollback');await x.ready();
  assert.ok(JSON.stringify(x.config)===JSON.stringify(x.baseline));
  assert.equal(x.rollbacks,1);
  assert.equal(x.record,'pending');
  await x.resume();x.click('reg-apply');await x.until(()=>x.$('keep'));
  assert.equal(x.record,'pending');
  x.click('keep');await x.until(()=>x.record==='completed');
  await x.until(()=>x.$('registration-entry')?.textContent.includes('registered on this router'));
  assert.equal(x.$('reg-open').disabled,false);
  assert.equal(x.$('reg-open').title,'Manage Smarter WiFi');
  x.click('reg-open');
  assert.equal(x.document.activeElement,x.$('reg-status'));
  x.click('reg-settings');
  assert.equal(x.document.activeElement,x.$('choose-ap'));
  assert.ok(JSON.stringify(x.config)===JSON.stringify(expected));
  assert.equal(x.kept,1);
  assert.equal(x.requests.filter(a=>a==='auth').length,1);
  assert.equal(x.requests.filter(a=>a==='poll').length,1);
  assert.equal(x.requests.filter(a=>a==='kept').length,1);
});

test('second-radio staging failure preserves the previous group and allows resuming the same registration',async t=>{
  const x=await fixture(t);
  await x.register();
  x.failStage=true;
  x.click('reg-apply');await x.until(()=>x.$('reload-wifi'));
  assert.equal(x.applies.length,0);
  assert.equal(x.record,'pending');
  assert.deepEqual(x.staged,{});
  assert.ok(JSON.stringify(x.config)===JSON.stringify(x.baseline));
  x.failStage=false;
  x.click('reload-wifi');await x.resume();
  assert.ok(x.$('new-key').value===pair.password&&x.$('ssid').value===pair.ssid);
  assert.equal(x.requests.filter(a=>a==='auth').length,1);
});

test('failed verification rolls back the whole group and leaves the daemon draft available',async t=>{
  const x=await fixture(t);
  await x.register();
  x.skip='ap1';
  x.click('reg-apply');await x.until(()=>x.$('keep'));
  x.click('keep');await x.until(()=>x.rollbacks===1);await x.ready();
  assert.equal(x.record,'pending');
  assert.equal(x.kept,0);
  assert.ok(JSON.stringify(x.config)===JSON.stringify(x.baseline));
  assert.equal(x.requests.filter(a=>a==='auth').length,1);
});

test('in-flight results cannot replace the manual draft after local cancellation',async t=>{
  const x=await fixture(t,'slow');
  await x.submit();await x.until(()=>x.release);
  x.click('reg-cancel');await x.until(()=>x.requests.includes('discard'));
  x.release();await wait();
  assert.equal(x.$('ssid').value,'Home');
  assert.ok(!x.$('new-key').value&&!x.$('reg-apply'));
  assert.equal(x.changes.length,0);
  assert.ok(!x.next());
});
test('a BSSID remap between registration and Apply cannot stage any credentials',async t=>{
  const x=await fixture(t,'one');
  await x.register();
  x.targets[1].bssid='02:14:00:00:00:0A';
  x.click('reg-apply');
  await x.until(()=>x.requests.includes('resume'));
  await x.until(()=>x.$('reload-wifi'));
  assert.equal(x.changes.length,0);
  assert.equal(x.applies.length,0);
  assert.equal(x.record,'pending');
});
test('an edited pair cannot be saved as the original registration',async t=>{
  const x=await fixture(t);
  await x.register();
  x.$('ssid').value='Edited';
  x.click('reg-apply');await wait();
  assert.equal(x.changes.length,0);
  assert.equal(x.applies.length,0);
});
for(const mode of ['http-anonymous','http-remote'])test(mode+' cannot start a router operation',async t=>{
  const x=await fixture(t,mode);
  const field=x.document.querySelector('input[type=password]');
  assert.ok(field.disabled&&field.placeholder&&!field.value);
  assert.deepEqual(x.requests,[]);
  assert.equal(x.calls.includes('uci.get'),false);
  assert.equal(x.$('reg-open').disabled,true);
});

test('blocked popups offer the original unused URL, cancel stops local polling',async t=>{
  const x=await fixture(t,'blocked');
  await x.start();
  assert.equal(x.opens,1);
  assert.equal(x.links,0);
  const link=x.$('reg-link');
  assert.ok(link.href===x.document.location.href+'#mock-setup='+ticket);
  assert.equal(link.target,'_blank');
  assert.ok(link.relList.contains('noopener')&&link.relList.contains('noreferrer'));
  x.click('reg-cancel');await x.ready();
  assert.ok(!x.next());
  assert.deepEqual(x.requests.filter(a=>a!=='state'),['auth','discard']);
});
for(const [mode,reason] of [['denied',/declined/],['unpriced',/unavailable for this location/],['expiry',/expired/]]){
  test(mode+' stops the hosted setup without changing Wi-Fi',async t=>{
    const x=await fixture(t,mode);
    await x.submit();await wait();
    if(mode==='expiry')x.tick(6000);
    await x.ready();
    assert.match(x.$('reg-error').textContent,reason);
    assert.ok(!x.next()&&!x.$('reg-apply'));
    assert.deepEqual(x.requests.filter(a=>a!=='state'),['auth','poll']);
    assert.equal(x.applies.length,0);
  });
}
test('a temporary error retries only the same setup after Retry-After',async t=>{
  const x=await fixture(t,'retry');
  await x.submit();await wait();x.tick(8000);await x.until(()=>x.$('reg-apply'));
  assert.deepEqual(x.requests.filter(a=>a!=='state'),['auth','poll','poll']);
  assert.equal(x.applies.length,0);
});
for(const [reason,mutate] of [
  ['a repeated BSSID',d=>d.networks[0].radios[0].bssid=radios[0].bssid],
  ['a missing credential',d=>delete d.networks[0].password],
  ['a changed profile',d=>d.networks[0].radios[0].profile='missing'],
  ['a different band',d=>d.networks[0].radios[0].band='6GHz'],
  ['an incompatible fifth BSSID octet',d=>d.networks[0].radios[0].bssid='02:11:22:33:AF:11'],
  ['an invalid suffix',d=>d.pricing='Free'],
  ['an invalid price',d=>d.price=0],
  ['an inconsistent mode',d=>d.mode='separate']
])test('rejects '+reason+' before filling any fields',async t=>{
  const x=await fixture(t);
  x.result=structuredClone(x.result);mutate(x.result);
  await x.submit();await x.ready();
  assert.equal(x.$('ssid').value,'Home');assert.ok(!x.$('new-key').value);
  assert.equal(x.$('reg-apply'),null);
  assert.equal(x.changes.length,0);
});
test('a changed protected draft is rejected again on save',async t=>{
  const x=await fixture(t);
  await x.register();
  x.result.networks[0].password='another-fictional-value';
  x.click('reg-apply');await x.until(()=>x.requests.includes('resume'));await wait();
  assert.equal(x.applies.length,0);assert.equal(x.changes.length,0);
  assert.equal(x.record,'pending');
});

test('setup is disabled when all APs have linked settings, manual editor remains available',async t=>{
  const x=await fixture(t,'linked');
  assert.equal(x.document.querySelector('#reg-open'),null);
  assert.match(x.$('registration-entry').textContent,/independently configurable secured access point/);
  assert.deepEqual(x.requests,[]);
  x.fill('ssid','Manual');
  assert.equal(x.$('review').disabled,false);
  assert.equal(x.changes.length,0);
});
test('a different selected AP leaves the previously displayed editor untouched',async t=>{
  const x=await fixture(t);
  x.result.networks=[{...pair5,radios:[radios[1]]}];
  await x.register();
  assert.equal(x.$('ssid').value,'Home');
  assert.ok(x.$('wireless').hidden&&!x.$('new-key').value);
  assert.ok(x.$('reg-ssid-0').value===pair5.ssid&&x.$('reg-key-0').value===pair5.password);
  x.click('reg-open');
  assert.equal(x.document.activeElement,x.$('reg-ssid-0'));
  assert.equal(x.$('reg-key-0').type,'password');
  x.click('reg-later');
  assert.ok(!x.$('wireless').hidden&&!x.$('reg-key-0'));
  assert.equal(x.$('ssid').value,'Home');
  await x.resume();
  x.click('reg-apply');await x.until(()=>x.$('keep'));
  assert.equal(x.changes.length,1);
  assert.equal(x.changes[0][1],'ap1');
  assert.ok(JSON.stringify(x.config.ap0)===JSON.stringify(x.baseline.ap0));
  assert.ok(!x.$('reg-key-0').value);
  x.click('keep');await x.until(()=>x.$('registration-entry')?.textContent.includes('registered on this router'));
});
test('separate credentials are masked by default, individually revealable and never stored in HTML',async t=>{
  const x=await fixture(t,'separate');
  await x.register();
  assert.equal(x.$('new-key').type,'password');
  assert.equal(x.$('reg-key-1').type,'password');
  assert.ok(x.$('new-key').value===pair.password&&x.$('reg-key-1').value===pair5.password);
  const revealSecond=x.$('reg-key-1').nextElementSibling;
  revealSecond.click();
  assert.equal(x.$('new-key').type,'password');
  assert.equal(x.$('reg-key-1').type,'text');
  revealSecond.click();
  assert.equal(x.$('reg-key-1').type,'password');
  const w=x.document.defaultView;
  const persisted=w.document.documentElement.outerHTML+JSON.stringify(w.localStorage)+JSON.stringify(w.sessionStorage);
  assert.ok(!persisted.includes(pair.password)&&!persisted.includes(pair5.password));
  assert.match(x.$('registration-review').textContent,/will disconnect/i);
});

function verifyHttpBoundary(x){
  const w=x.document.defaultView;
  assert.equal(x.modules.includes('simplify.wifi'),false);
  assert.ok(x.calls.every(c=>c==='simplify.registration.call'));
  assert.equal(x.reveals.length,0);
  const persisted=x.document.documentElement.outerHTML+JSON.stringify(w.localStorage)+JSON.stringify(w.sessionStorage);
  const values=[...x.document.querySelectorAll('input')].map(i=>i.value).join(',');
  const payload=JSON.stringify(x.replies);
  for(const secret of [pair.password,pair5.password,'fixture-original']){
    assert.ok(!values.includes(secret)&&!persisted.includes(secret)&&!payload.includes(secret));
  }
  assert.ok(!persisted.includes(ticket));
  assert.ok(!/"(?:password|deviceCredential|nonce|setupId|apiKey|requestId)":/.test(payload));
  for(const field of x.document.querySelectorAll('input[type=password]'))
    assert.ok(!field.value&&field.disabled&&field.placeholder==='••••••••');
  assert.equal(x.document.querySelector('.sw-copy, [aria-label="Show new password"], #reg-code, #reg-approval'),null);
}

for(const mode of ['http-one','http-shared','http-separate'])test(mode+' authorises, stages a protected group and allows secure reconnect, undo and retry',async t=>{
  const x=await fixture(t,mode);
  assert.deepEqual(x.requests,['state']);
  verifyHttpBoundary(x);
  await x.start();
  assert.equal(x.destination,'http://192.168.1.1/#mock-setup='+ticket);
  assert.ok(x.isolated&&x.popupOpenedBeforeAuth);
  x.tick(5000);await x.until(()=>x.next()?.ms===9000);
  x.created=true;x.tick(9000);
  await x.until(()=>x.$('reg-apply'));
  assert.equal(x.$('reg-ssid-0').value,pair.ssid);
  if(mode!=='http-one')assert.equal(x.$('reg-ssid-1').value,mode==='http-separate'?pair5.ssid:pair.ssid);
  assert.match(x.$('registration-entry').textContent,/Home \(2.4 GHz\)/);
  assert.match(x.$('registration-review').textContent,/will disconnect/);
  assert.match(x.$('registration-review').textContent,/Ethernet/);
  verifyHttpBoundary(x);
  assert.equal(x.$('reg-apply').disabled,true);
  x.click('reg-apply');await wait();
  assert.deepEqual(x.config,x.baseline);
  assert.equal(x.applies.length,0);
  x.click('reg-recovery');x.click('reg-apply');
  await x.until(()=>x.$('rollback'));
  assert.deepEqual(x.applies,[{seconds:90,checked:true}]);
  assert.equal(x.config.ap0.key,pair.password);
  assert.equal(x.config.ap1.key,mode==='http-one'?x.baseline.ap1.key:mode==='http-separate'?pair5.password:pair.password);
  assert.deepEqual(x.config.smo_guest,x.baseline.smo_guest);
  verifyHttpBoundary(x);
  x.click('rollback');await x.ready();
  assert.equal(x.record,'pending');
  assert.deepEqual(x.config,x.baseline);
  await x.resume();
  assert.equal(x.$('reg-recovery').checked,false);
  x.click('reg-recovery');x.click('reg-apply');await x.until(()=>x.$('keep'));
  x.click('keep');await x.until(()=>x.record==='completed');
  await x.until(()=>x.$('reg-open')?.dataset.setupState==='completed');
  assert.equal(x.$('reg-open').disabled,false);
  assert.equal(x.$('reg-open').textContent,'Manage Smarter WiFi');
  x.click('reg-open');
  assert.equal(x.document.activeElement,x.$('reg-status'));
  assert.equal(x.$('reg-settings'),null);
  assert.equal(x.kept,1);
  assert.deepEqual(x.requests.filter(a=>a!=='state'),['auth','poll','poll','resume','apply','rollback','resume','resume','apply','confirm']);
  verifyHttpBoundary(x);
});

test('HTTP enrolment and authorisation retries honour backoff and use only the original popup',async t=>{
  const x=await fixture(t,'http-enrol');
  x.click('reg-open');await x.until(()=>x.next()?.ms===8000);
  assert.equal(x.links,0);
  x.tick(8000);await x.until(()=>x.next()?.ms===10000);
  assert.equal(x.links,0);
  x.tick(10000);await x.until(()=>x.links===1);
  assert.equal(x.opens,1);
  x.created=true;x.tick(5000);await x.until(()=>x.$('reg-apply'));
  assert.deepEqual(x.requests,['state','auth','auth','auth','poll']);
  verifyHttpBoundary(x);
});
test('HTTP cancellation during enrolment stops retries, retains the saved claim and opens no URL',async t=>{
  const x=await fixture(t,'http-enrol');
  x.click('reg-open');await x.until(()=>x.next()?.ms===8000);
  x.click('reg-cancel');await x.ready();
  assert.equal(x.next(),undefined);
  assert.equal(x.links,0);
  assert.equal(x.record,'starting');
  assert.equal(x.$('reg-open').dataset.setupState,'starting');
  assert.deepEqual(x.requests,['state','auth']);
});

for(const [code,copy] of [
  ['inventory_limit_reached',/vendor’s device limit/],
  ['gateway_disabled',/until Simplify launches the gateway/],
  ['already_enrolled',/recover access/],
  ['invalid_device',/provisioning review/],
  ['invalid_enrollment_key',/vendor needs to update/],
  ['device_not_authorised',/not authorised/],
  ['pending_enrollment_mismatch',/identity has changed/]
])test('HTTP '+code+' stops automatic setup without touching wireless',async t=>{
  const x=await fixture(t,'http');
  x.authError=code;
  x.click('reg-open');await x.until(()=>x.$('reg-open').dataset.setupState===code);
  assert.match(x.$('registration-entry').textContent,copy);
  assert.ok(x.$('reg-open').disabled);
  assert.equal(x.next(),undefined);
  assert.equal(x.links,0);
  assert.deepEqual(x.requests,['state','auth']);
  verifyHttpBoundary(x);
});
for(const mode of ['http-blocked','http-other-device'])test(mode+' completes by polling only, without an approval or opener',async t=>{
  const x=await fixture(t,mode);
  await x.start();
  if(mode==='http-blocked'){
    assert.equal(x.links,0);
    assert.ok(x.$('reg-link').href==='http://192.168.1.1/#mock-setup='+ticket);
    assert.equal(x.$('reg-link').rel,'noopener noreferrer');
  }else{
    assert.equal(x.destination,'https://register.simplify.network/os/v1/login?ticket='+ticket);
    assert.ok(x.isolated);
  }
  x.created=true;x.tick(5000);await x.until(()=>x.$('reg-apply'));
  assert.deepEqual(x.requests,['state','auth','poll']);
  assert.deepEqual(x.config,x.baseline);
  verifyHttpBoundary(x);
});
test('HTTP recovering a pending setup after reload uses only the stored operation',async t=>{
  const x=await fixture(t,'http-awaiting');
  x.created=true;x.tick(5000);await x.until(()=>x.$('reg-apply'));
  assert.deepEqual(x.requests,['state','poll']);
  assert.equal(x.opens,0);
  verifyHttpBoundary(x);
});
test('HTTP recovering an unconfirmed apply resumes the remaining timer, including rollback',async t=>{
  const x=await fixture(t,'http-reboot');
  assert.equal(x.$('time-left').textContent,'47 seconds left');
  x.click('rollback');await x.ready();await x.resume();
  assert.deepEqual(x.requests,['state','rollback','state','resume']);
  assert.equal(x.record,'pending');
  verifyHttpBoundary(x);
});
test('HTTP blocked stage and failed verification both keep a resumable draft, never another auth',async t=>{
  const x=await fixture(t,'http-resume');
  await x.resume();
  x.failStage=true;
  x.click('reg-recovery');x.click('reg-apply');await x.until(()=>x.$('reload-wifi'));
  assert.deepEqual(x.config,x.baseline);
  x.failStage=false;x.click('reload-wifi');
  await x.resume();x.click('reg-recovery');x.click('reg-apply');await x.until(()=>x.$('keep'));
  x.failVerify=true;x.click('keep');await x.until(()=>x.rollbacks===1);
  await x.ready();
  assert.equal(x.record,'pending');
  assert.deepEqual(x.config,x.baseline);
  assert.ok(!x.requests.includes('auth')&&!x.requests.includes('poll'));
  verifyHttpBoundary(x);
});
test('HTTPS credentials come from the same-origin POST with CSRF, never generic RPC',async t=>{
  const x=await fixture(t,'tls-ok');
  await x.register();
  assert.equal(x.$('new-key').value,pair.password);
  assert.equal(x.$('new-key').type,'password');
  assert.deepEqual(x.reveals,[{url:'/cgi-bin/luci/admin/simplify/wifi/reveal',
    method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},body:{token:'test-csrf',draftId}}]);
  assert.ok(!JSON.stringify(x.replies).includes(pair.password));
  x.click('reg-apply');await x.until(()=>x.$('keep'));
  assert.equal(x.reveals.length,2);
  x.click('keep');await x.until(()=>x.record==='completed');
  await x.until(()=>x.$('reg-open')?.dataset.setupState==='completed');
});
for(const mode of ['tls-denied','tls-wrong-id'])test(mode+' leaves manual editing and the saved draft intact',async t=>{
  const x=await fixture(t,mode);
  await x.submit();await x.ready();
  assert.match(x.$('reg-error').textContent,/could not be opened securely/);
  assert.equal(x.$('new-key').value,'');
  assert.equal(x.record,'pending');
  x.fill('ssid','Manual');
  assert.equal(x.$('review').disabled,false);
  assert.equal(x.calls.includes('uci.set'),false);
});

for(const origin of ['http://127.0.0.1:18080','https://127.0.0.1:18443'])test('QEMU mock wizard completes on '+origin+' without the gateway',async t=>{
  const dom=new JSDOM('<main></main>',{
    url:origin+'/cgi-bin/luci/admin/simplify/wifi#mock-setup='+ticket,runScripts:'outside-only'
  });
  const w=dom.window,d=w.document,$=id=>d.getElementById(id),calls=[],assets=[];
  t.after(()=>w.close());
  const rpc={getSessionID:()=>'qemu-session',declare:()=>async (method,body)=>{
    calls.push(method);
    if(method==='mockDetails'&&body.ticket===ticket)
      return {ok:true,page:'sample-page',model:'OpenWrt virtual router',timezone:'Asia/Kuala_Lumpur',bands:['2.4GHz']};
    if(method==='mockSignIn'&&body.page==='sample-page'&&body.provider==='Google')return {ok:true};
    if(method==='mockCreate'&&body.page==='sample-page'&&body.networks[0].wifiName==='TestWiFi')return {ok:true};
    return {ok:false};
  }};
  const L=w.L={loaded:true};
  w.TextEncoder=TextEncoder;
  const factory=new Function('baseclass','rpc','L','location','fetch',read('resources/simplify/registration.js'));
  const service=factory({extend:x=>x},rpc,L,w.location,()=>{throw Error('Unexpected fetch')});
  L.require=async name=>name==='simplify.registration'?service:null;
  const hosted=read('simplify/hosted.js');
  d.head.append=tag=>{
    assets.push(tag.src);
    w.eval(hosted+'\nglobalThis.DemoPortal=DemoPortal;');
    tag.onload();
  };
  w.eval(read('simplify/setup-window.js'));await wait();
  assert.equal(w.location.hash,'');
  assert.deepEqual(assets,[origin+'/luci-static/simplify/hosted.js']);
  assert.match(d.body.textContent,/No real social account/);
  assert.equal(d.querySelector('input[type="password"]'),null);
  $('Google').click();await wait();
  $('name-0').value='TestWiFi';
  $('name-0').dispatchEvent(new w.Event('input'));
  const warning=$('portal-error');
  $('create').click();
  assert.equal(warning.textContent,'Choose access and pricing.');
  $('location').click();
  assert.equal(warning.textContent,'Choose access and pricing.');
  $('location').click();
  d.querySelector('input[value="Public"]').click();
  d.querySelector('input[value="Free"]').click();
  $('create').click();
  assert.equal(warning.textContent,'Confirm the sample location.');
  $('location').click();
  assert.equal(warning.textContent,'');
  $('location').click();$('create').click();
  assert.equal(warning.textContent,'Confirm the sample location.');
  $('location').click();await wait();
  assert.deepEqual(calls,['mockDetails','mockSignIn']);
  $('create').click();await wait();
  assert.match(d.body.textContent,/Setup submitted/);
  assert.deepEqual(calls,['mockDetails','mockSignIn','mockCreate']);
  assert.ok(!d.documentElement.outerHTML.includes(ticket));
});

const intentKey='simplify.host.start';
function hostShell(t,http=false){
  const base=(http?'http://192.168.1.1':'https://router.invalid')+'/cgi-bin/luci/admin/simplify/';
  const dom=new JSDOM('<div class="shell"><div id="maincontent" data-page="host"></div>'+
    '<a data-view="host" href="'+base+'host">Your Smarter WiFi</a>'+
    '<a data-view="wifi" href="'+base+'wifi">Wi-Fi</a>'+
    '<button id="signout"></button></div><dialog id="details"></dialog><div id="toast"></div>',{
    url:base+'host',runScripts:'outside-only',pretendToBeVisual:true
  });
  const w=dom.window,visited=[],unexpected=[];
  t.after(()=>{w.close();assert.deepEqual(unexpected,[])});
  w.open=()=>unexpected.push('popup');
  w.L={loaded:true,require:async()=>unexpected.push('rpc')};
  w.matchMedia=()=>({matches:false,addEventListener(){}});
  w.testLocation={assign:url=>visited.push(url)};
  w.eval('(function(location){'+read('simplify/shell.js')+'\nwindow.shell=SW})(window.testLocation)');
  const now=w.Date.now();
  w.Date.now=()=>now;
  function launch(){
    w.shell.beginSetup();
    assert.deepEqual(visited,[base+'wifi']);
    const storage={...w.sessionStorage};
    assert.deepEqual(storage,{[intentKey]:String(now)});
    return {wifi:visited[0],storage,now,host:base+'host'};
  }
  return {w,launch,visited};
}

test('LuCI places a stable Your Smarter WiFi destination after Ask Claudia',()=>{
  const template=fs.readFileSync(path.join(__dirname,'../files/usr/share/ucode/luci/template/simplify/dashboard.ut'),'utf8');
  const section=template.slice(template.indexOf("['Smarter WiFi', ["),template.indexOf("['Connection', ["));
  assert.match(section,/\['support','sparkles','Ask Claudia',true\],\s*\['host','wifi-plus','Your Smarter WiFi',can_host\]/);
  assert.doesNotMatch(template,/id="reg-open"|wifi-setup|Set up Smarter WiFi/);
});

test('host launcher preserves existing draft and busy guards and never starts on blocked storage',t=>{
  const {w,visited}=hostShell(t);
  for(const [dirty,busy] of [[true,false],[false,true]]){
    w.shell.guardChanges(()=>dirty,()=>busy);
    w.shell.beginSetup();
    assert.match(w.document.getElementById('toast').textContent,/Finish your current changes/);
    assert.equal(w.sessionStorage.length,0);
  }
  w.shell.guardChanges(()=>false,()=>false);
  w.Storage.prototype.setItem=()=>{throw Error('storage unavailable')};
  w.shell.beginSetup();
  assert.match(w.document.getElementById('toast').textContent,/session storage/);
  assert.deepEqual(visited,[]);
});

test('a host intent is single-use and ignores malformed, stale and future timestamps',t=>{
  const {w,launch}=hostShell(t);
  const {now}=launch();
  assert.equal(w.shell.consumeSetupIntent(),true);
  assert.equal(w.shell.consumeSetupIntent(),false);
  for(const stamp of ['bad',String(now-30000),String(now+1)]){
    w.sessionStorage.setItem(intentKey,stamp);
    assert.equal(w.shell.consumeSetupIntent(),false);
    assert.equal(w.sessionStorage.length,0);
  }
});

for(const http of [false,true])test((http?'HTTP':'HTTPS')+' host setup hands off once and cancellation closes the inline wizard',async t=>{
  const intent=hostShell(t,http).launch();
  const x=await fixture(t,http?'http':'ready',intent);
  await x.until(()=>x.$('reg-cancel'));
  assert.equal(x.document.defaultView.sessionStorage.length,0);
  assert.equal(x.document.querySelector('[data-view="host"]').textContent,'Your Smarter WiFi');
  assert.equal(x.$('reg-open').hidden,true);
  assert.deepEqual(x.requests,['state','auth']);
  assert.deepEqual(x.portals,[ticket]);
  assert.equal(x.opens,0);
  assert.equal(x.$('reg-link'),null);
  assert.ok(x.document.querySelector('dialog.sw-portal[open]'));
  x.click('reg-cancel');
  await x.until(()=>x.$('reg-open').dataset.setupState==='idle');
  assert.equal(x.document.querySelector('dialog.sw-portal'),null);
  assert.deepEqual(x.requests,['state','auth','discard']);
  assert.equal(x.next(),undefined);
  assert.equal(x.applies.length,0);
  assert.deepEqual(x.config,x.baseline);
  if(http)verifyHttpBoundary(x);
});

test('Continue setup uses the rotated wizard ticket on the existing operation',async t=>{
  const x=await fixture(t,'http-awaiting',hostShell(t,true).launch());
  await x.until(()=>x.$('reg-cancel'));
  assert.deepEqual(x.requests,['state','hostContinue']);
  assert.deepEqual(x.portals,['r'.repeat(43)]);
  assert.equal(x.opens,0);
  x.created=true;x.tick(5000);
  await x.until(()=>x.$('reg-apply'));
  assert.deepEqual(x.requests,['state','hostContinue','poll']);
  assert.equal(x.document.querySelector('dialog.sw-portal'),null);
  assert.equal(x.applies.length,0);
  assert.deepEqual(x.config,x.baseline);
  verifyHttpBoundary(x);
});

for(const http of [false,true])test((http?'HTTP':'HTTPS')+' Review changes opens the saved draft and returns to the host after confirmation',async t=>{
  const intent=hostShell(t,http).launch();
  const x=await fixture(t,http?'http-resume':'resume',intent);
  await x.until(()=>x.$('reg-apply'));
  assert.deepEqual(x.requests,['state','resume']);
  assert.deepEqual(x.portals,[]);
  assert.equal(x.opens,0);
  assert.equal(x.document.defaultView.sessionStorage.length,0);
  assert.equal(x.$(http?'reg-ssid-0':'ssid').value,pair.ssid);
  assert.equal(x.$('reg-open').hidden,true);
  assert.deepEqual(x.config,x.baseline);
  assert.equal(x.applies.length,0);
  x.click('reg-later');
  assert.equal(x.$('reg-open').hidden,false);
  assert.equal(x.document.querySelector('[data-view="host"]').textContent,'Your Smarter WiFi');
  await x.resume();
  if(http){verifyHttpBoundary(x);x.click('reg-recovery')}
  x.click('reg-apply');
  await x.until(()=>x.$('keep'));
  assert.deepEqual(x.visited,[]);
  x.click('keep');
  await x.until(()=>x.visited.length);
  assert.deepEqual(x.visited,[intent.host]);
  assert.equal(x.record,'completed');
  assert.equal(x.kept,1);
  assert.equal(x.requests.includes('auth'),false);
  assert.equal(x.requests.includes('poll'),false);
});

test('an intent cannot start a second registration on a completed router',async t=>{
  const x=await fixture(t,'managed',hostShell(t).launch());
  assert.equal(x.$('reg-open').hidden,true);
  assert.equal(x.document.querySelector('[data-view="host"]').textContent,'Your Smarter WiFi');
  assert.deepEqual(x.requests,['state']);
  assert.deepEqual(x.portals,[]);
  assert.equal(x.document.defaultView.sessionStorage.length,0);
  assert.equal(x.opens+x.applies.length,0);
});
