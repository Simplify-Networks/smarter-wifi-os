// Run with node --test tests/your-wifi.test.cjs and jsdom 26 available.
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const source=['segments','your-wifi'].map(name=>fs.readFileSync(
  path.join(__dirname,'../files/www/luci-static/simplify',name+'.js'),'utf8')).join('\n');
const owner={provider:'Google',name:'Alex'};
const visitor={provider:'WeChat',name:'Jo'};
const router={name:'Study <West>',model:'OpenWrt virtual router',timezone:'Asia/Kuala_Lumpur'};
const now=Date.parse('2026-04-17T08:00:00+08:00');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const clean=o=>JSON.parse(JSON.stringify(o));
function sample(){
  const networks=[
    {hotspotId:'shared',ssid:'Study',bands:['2.4GHz','5GHz'],access:'Private',approved:['Alex'],pricing:'Paid',price:2.5,currency:'MYR'},
    {hotspotId:'other',ssid:'Garden',bands:['6GHz'],access:'Public',approved:[],pricing:'Free',price:0,currency:'MYR'}
  ];
  const usage=networks.map(({hotspotId},i)=>({
    hotspotId, hourly:Array.from({length:24},(_,h)=>h===8?100*(i+1):0),
    daily:Array.from({length:31},(_,d)=>100*(i+1)+d)
  }));
  return {ok:true,router,account:owner,state:'completed',networks,updatedAt:now,usage};
}
function fixture(t,data=sample()){
  const dom=new JSDOM('<div id="host-account"></div><main id="host"></main>',{
    runScripts:'outside-only',pretendToBeVisual:true,url:'https://router.test/cgi-bin/luci/admin/simplify/host'
  });
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),all=s=>Array.from(d.querySelectorAll(s));
  const errors=[];
  w.TextEncoder=TextEncoder;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
  w.addEventListener('error',e=>{errors.push(e.message);e.preventDefault()});
  w.fetch=w.XMLHttpRequest=()=>{errors.push('unexpected external request');throw Error('offline')};
  w.eval(source+'\nwindow.ui=YourWifi;');
  const ui=w.ui;
  t.after(()=>{ui.destroy();w.close();assert.deepEqual(errors,[])});
  const calls=[],messages=[],events=[];
  const service={
    hostState:()=>({ok:true,state:data.state,account:data.account,router:data.router,
      networks:data.state==='completed'?data.networks:[]}),
    hostUsage:()=>data,
    hostLogout:()=>{data.state='signedOut';data.account=null;return service.hostState()},
    hostLogin:({provider})=>{
      data.account=provider===owner.provider?owner:visitor;
      data.state=data.account===owner?'completed':'foreign';
      return service.hostState();
    },
    hostPolicy:p=>{
      Object.assign(data.networks.find(n=>n.hotspotId===p.hotspotId),p);
      return service.hostState();
    }
  };
  const request=async(a,p)=>{
    calls.push([a,clean(p)]);
    if(!service[a])errors.push('unexpected action '+a);
    return structuredClone(await service[a](clean(p)));
  };
  const mount=()=>ui.mount({root:$('#host'),icon:()=>'',request,assets:'/',toast:text=>messages.push(text),
    setup:()=>events.push('setup'),go:key=>events.push(key),onSignout:()=>events.push('signed out')});
  const click=selector=>{const target=$(selector);assert.ok(target,'Missing '+selector);target.click()};
  const segment=(key,value)=>click('[data-segment="yw-'+key+'"] button[value="'+value+'"]');
  const network=value=>{const el=$('#yw-network');el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}))};
  const metrics=()=>all('.yw-total strong').map(el=>el.textContent);
  return {w,d,ui,data,$,all,click,segment,network,metrics,service,calls,messages,events,mount};
}

test('show only network settings and data usage, even if an older service adds extra fields',async t=>{
  const x=fixture(t);
  Object.assign(x.data,{balance:9876.54,transactions:[{id:'hidden-session',giga:8,earnings:321}]});
  await x.mount();
  assert.deepEqual(x.calls.map(c=>c[0]),['hostState','hostUsage']);
  assert.equal(x.all('.yw-network').length,2);
  assert.match(x.$('.yw-model').textContent,/Study <West>/);
  assert.equal(x.$('west'),null);
  assert.match(x.$('.yw-network').textContent,/Private.*Paid.*MYR 2.50/);
  assert.doesNotMatch(x.d.body.textContent,/giga|balance|earnings|transactions|hidden-session|9876/i);
  assert.equal(x.$('.yw-tx, .yw-facts, #yw-transactions, #yw-metric'),null);
  assert.equal(x.all('#yw-bars button').length,17);
  assert.deepEqual(x.metrics(),['5.37 GB']);
  x.segment('period','today');
  assert.equal(x.all('#yw-bars button').length,24);
  assert.deepEqual(x.metrics(),['300 MB']);
  x.network('shared');
  assert.deepEqual(x.metrics(),['100 MB']);
  x.click('#yw-bars [data-i="8"]');
  assert.match(x.$('#yw-readout').textContent,/08:00.*100 MB$/);
  x.segment('period','week');
  assert.equal(x.all('#yw-bars button').length,7);
  assert.deepEqual(x.metrics(),['721 MB']);
  x.network('other');
  assert.deepEqual(x.metrics(),['1.42 GB']);
});

test('aggregate counters are unique to this router and stay numeric',t=>{
  const {ui,data}=fixture(t);
  data.usage.push({...data.usage[0],hotspotId:'another-router'},data.usage[0]);
  assert.equal(ui.activity(data,'today','').total,300);
  data.usage[0].daily[0]={amount:10};
  assert.equal(ui.activity(data,'week',''),null);
  assert.equal(ui.activity(data,'week','other').total,1421);
  assert.equal(ui.activity(data,'today','another-router'),null);
});

test('usage can be retried without blocking access to networks',async t=>{
  const x=fixture(t),normal=x.service.hostUsage;
  x.service.hostUsage=()=>{throw Error('offline')};
  await x.mount();
  assert.match(x.$('#host').textContent,/Data usage unavailable/);
  assert.equal(x.all('.yw-network').length,2);
  assert.deepEqual(x.metrics(),[]);
  x.service.hostUsage=normal;
  x.click('#yw-retry');await tick();
  assert.deepEqual(x.metrics(),['5.37 GB']);
});

test('empty legacy registrations do not show invented usage',async t=>{
  const x=fixture(t);
  x.data.networks=[];x.data.usage=[];
  await x.mount();
  assert.match(x.$('.yw-networks').textContent,/older registration/);
  assert.equal(x.$('.yw-chart'),null);
});

test('a foreign account can switch identities without viewing ownership details or creating a duplicate',async t=>{
  const x=fixture(t);
  x.data.account=visitor;x.data.state='foreign';
  await x.mount();
  assert.deepEqual(x.calls.map(([a])=>a),['hostState']);
  assert.ok(x.$('#yw-switch')&&x.$('#yw-help'));
  assert.equal(x.$('#yw-create, #yw-manage, .yw-tx'),null);
  assert.doesNotMatch(x.d.body.textContent,/Alex|Garden/);
  x.click('#yw-switch');await tick();
  assert.equal(x.all('[data-provider]').length,4);
  x.click('[data-provider=Google]');await tick();
  assert.ok(x.$('#yw-manage'));
  assert.deepEqual(x.calls.map(([a])=>a),['hostState','hostLogout','hostLogin','hostState','hostUsage']);
});

test('only a new social identity needs consent and mobile verification, with no code in the RPC',async t=>{
  const x=fixture(t);
  x.data.account=null;x.data.state='signedOut';
  await x.mount();
  assert.match(x.$('#yw-title').textContent,/Sign in to Smarter WiFi/);
  assert.doesNotMatch(x.d.body.textContent,/giga|balance|earnings|transactions/i);
  assert.equal(x.$('[data-yw=signup]'),null);
  const login=x.service.hostLogin;
  x.service.hostLogin=args=>args.registered?login(args):{ok:false,error:'registration_required'};
  x.click('[data-provider=Google]');await tick();x.click('#yw-whatsapp');
  assert.match(x.$('#yw-alert').textContent,/Confirm/);
  x.click('#yw-accept');x.click('#yw-sms');
  const code=x.$('#yw-demo-code').textContent;
  x.click('#yw-resend');x.$('#yw-code').value=code;x.click('#yw-verify');
  assert.match(x.$('#yw-alert').textContent,/sample code/);
  assert.equal(x.calls.length,2);
  x.$('#yw-code').value=x.$('#yw-demo-code').textContent;x.click('#yw-verify');
  await tick();
  assert.deepEqual(x.calls[2],['hostLogin',{provider:'Google',newUser:true,registered:true}]);
  assert.equal(x.$('dialog'),null);
  assert.equal(x.events.length,0);
});

test('a delayed response cannot restore network details after signing out',async t=>{
  const x=fixture(t);
  await x.mount();
  let resolve;
  const old=structuredClone(x.data);
  x.service.hostUsage=()=>new Promise(done=>{resolve=done});
  const pending=x.ui.refresh();await tick();
  assert.equal(x.$('.yw-network, #yw-bars'),null);
  x.click('[data-yw=account]');x.click('#yw-logout');await tick();
  resolve(old);await pending;
  assert.deepEqual(x.events,['signed out']);
  assert.ok(x.$('#yw-signin'));
  assert.doesNotMatch(x.d.body.textContent,/Alex|Garden/);
  assert.equal(x.$('dialog, .yw-network, #yw-bars'),null);
  assert.equal(x.w.sessionStorage.length+x.w.localStorage.length,0);
});

test('a cancelled login leaves the router and its independent Wi-Fi editor available',async t=>{
  const x=fixture(t);
  x.data.state='signedOut';x.data.account=null;
  await x.mount();
  x.click('dialog [data-yw=close]');
  assert.ok(x.$('#yw-signin')&&x.$('#host-account [data-yw=signin]'));
  assert.equal(x.$('[data-yw=signup]'),null);
  assert.deepEqual(x.calls,[['hostState',{}]]);
  assert.deepEqual(x.events,[]);
});

test('create, continue and review are separate states of one setup action',async t=>{
  const x=fixture(t);
  x.data.state='idle';await x.mount();
  for(const [state,action] of [['idle','create'],['starting','continue'],['awaiting','continue'],['pending','review']]){
    x.data.state=state;await x.ui.refresh();
    assert.equal(x.all('#yw-create, #yw-continue, #yw-review').length,1);
    x.click('#yw-'+action);
  }
  assert.deepEqual(x.events,['setup','setup','setup','setup']);
  x.data.state='applying';await x.ui.refresh();x.click('#yw-wifi');
  assert.equal(x.events.at(-1),'wifi');
  assert.ok(x.calls.every(([a])=>a==='hostState'));
});

test('the inline portal reuses the account, sends only selected main bands and requires location consent',async t=>{
  const x=fixture(t);
  x.w.eval(fs.readFileSync(path.join(__dirname,'../files/www/luci-static/simplify/hosted.js'),'utf8')+
    '\nwindow.DemoPortal=DemoPortal;');
  x.data.state='awaiting';
  await x.mount();
  x.service.mockDetails=()=>({ok:true,page:'demo',bands:['2.4GHz','5GHz'],model:router.model});
  x.service.mockSignIn=x.service.mockCreate=()=>({ok:true});
  x.d.body.insertAdjacentHTML('beforeend','<button id="reg-cancel">Cancel</button>');
  const dialog=x.ui.portal('sample-ticket');
  await tick();
  assert.deepEqual(x.calls.map(([a])=>a),['hostState','hostState','mockDetails','mockSignIn']);
  assert.equal(x.calls.at(-1)[1].provider,'Google');
  assert.equal(x.$('[data-provider], #Google, .portal-guest input, .band[value="6GHz"]'),null);
  assert.equal(x.all('.band').length,2);
  assert.ok(x.$('.portal-guest'));
  assert.doesNotMatch(dialog.textContent,/longitude|latitude/i);
  x.click('#separate');assert.equal(x.all('#names input').length,2);
  x.click('.band[value="5GHz"]');
  assert.equal(x.$('#portal-mode').hidden,true);
  assert.equal(x.all('#names input').length,1);
  x.$('#name-0').value='Studio';
  x.$('#name-0').dispatchEvent(new x.w.Event('input',{bubbles:true}));
  x.click('input[value=Public]');x.click('input[value=Paid]');x.click('#create');
  assert.match(x.$('#portal-error').textContent,/location/);
  assert.ok(!x.calls.some(([a])=>a==='mockCreate'));
  x.click('#location');x.click('#create');await tick();
  assert.equal(x.calls.at(-1)[0],'mockCreate');
  assert.deepEqual(x.calls.at(-1)[1].networks,[{wifiName:'Studio',bands:['2.4GHz']}]);
  assert.equal(x.calls.at(-1)[1].mode,'single');
  assert.deepEqual(x.events,[]);
});

for(const change of ['foreign','mismatched identity','access denied','offline','idle'])test('refresh closes the previous network editor on '+change,async t=>{
  const x=fixture(t);
  await x.mount();
  x.click('[data-yw=policy]');
  assert.ok(x.$('#yw-save-policy'));
  if(change==='foreign'||change==='idle')x.data.state=change;
  if(change==='mismatched identity')x.service.hostUsage=()=>({...x.data,account:visitor});
  if(change==='access denied')x.service.hostUsage=()=>({ok:false,error:'access_denied'});
  if(change==='offline')x.service.hostUsage=()=>{throw Error('offline')};
  await x.ui.refresh();
  assert.equal(x.$('#yw-save-policy, #yw-bars'),null);
});

test('editing approved users is isolated from router settings and aggregate usage',async t=>{
  const x=fixture(t);
  await x.mount();
  const metrics=x.metrics();
  x.click('#yw-manage');x.click('dialog [data-yw=policy]');
  x.$('#yw-name').value='alex';x.click('.yw-add button');
  assert.match(x.$('#yw-alert').textContent,/unique/);
  x.$('#yw-name').value='Guest';x.click('.yw-add button');
  x.click('#yw-list [data-index="0"]');x.segment('price','Free');
  x.click('#yw-save-policy');await tick();
  assert.deepEqual(x.calls.filter(([a])=>a==='hostPolicy'),[
    ['hostPolicy',{hotspotId:'shared',access:'Private',pricing:'Free',approved:['Guest']}]
  ]);
  x.click('[data-yw=policy]');x.segment('access','Public');
  assert.ok(x.$('#yw-members').hidden);
  assert.match(x.$('#yw-explain').textContent,/clears/);
  x.click('#yw-save-policy');await tick();
  assert.deepEqual(x.data.networks[0].approved,[]);
  assert.deepEqual(x.events,[]);
  assert.deepEqual(x.metrics(),metrics);
});
