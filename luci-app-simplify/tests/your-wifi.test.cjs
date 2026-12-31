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
function row(id,time,mb,earnings,change={}){
  return {id,at:typeof time==='number'?time:Date.parse(time),hotspotId:'shared',
    mb,earnings,currency:'MYR',giga:0.25,type:'Wi-Fi session',status:'Completed',...change};
}
function sample(){
  const networks=[
    {hotspotId:'shared',ssid:'Study',bands:['2.4GHz','5GHz'],access:'Private',approved:['Alex'],pricing:'Paid',price:2.5,currency:'MYR'},
    {hotspotId:'other',ssid:'Garden',bands:['6GHz'],access:'Public',approved:[],pricing:'Free',price:0,currency:'MYR'}
  ];
  const transactions=[
    row('before-midnight','2026-04-16T15:59:59Z',220,0.1),
    row('pending',now,50,0.75,{status:'Pending',giga:-0.5}),
    row('midnight','2026-04-16T16:00:00Z',500,0.2),
    row('garden',now-1000,250,0,{hotspotId:'other'}),
    row('first-weekday','2026-04-11T00:00:00+08:00',100,0.32),
    row('month-start','2026-04-01T00:00:00+08:00',980,0.48),
    row('last-month','2026-03-31T23:59:59+08:00',501,15),
    row('future',now+1,9000,55),row('invalid',NaN,5100,50),
    row('midnight',now-2000,500,0.2),
    row('foreign',now,2000,80,{hotspotId:'another-router'})
  ];
  return {ok:true,router,account:owner,state:'completed',networks,updatedAt:now,scope:'router',balance:25.75,transactions};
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
    hostReport:()=>data,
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
  const metrics=()=>all('.yw-metric > strong').map(el=>el.textContent);
  return {w,d,ui,data,$,all,click,segment,network,metrics,service,calls,messages,events,mount};
}

test('calendar buckets and aggregates include each local transaction once and omit future, invalid and unrelated activity',t=>{
  const {data,ui}=fixture(t);
  for(const [period,bucketCount,mb,earned,count] of [
    ['today',24,800,20,3],['week',7,1120,62,5],['month',17,2100,110,6]
  ]){
    const result=ui.activity(data,period,'');
    assert.equal(result.buckets.length,bucketCount);
    assert.equal(result.items.length,count);
    assert.deepEqual(clean(result.totals),{mb,earned,pending:75});
    assert.ok(result.items.every((r,i)=>!i||r.at<=result.items[i-1].at));
    for(const field of ['mb','earned','pending'])
      assert.equal(result.buckets.reduce((sum,r)=>sum+r[field],0),result.totals[field]);
  }
  const local=ui.activity(data,'today','shared');
  assert.equal(local.buckets[0].mb,500);
  assert.equal(local.buckets[8].pending,75);
  assert.deepEqual(clean(local.items.map(t=>t.id)),['pending','midnight']);
});

test('the router calendar handles year boundaries and repeated DST hours',t=>{
  const {data,ui}=fixture(t);
  data.updatedAt=Date.parse('2027-01-01T01:00+08:00');
  data.transactions=[row('new',data.updatedAt,60,1),row('old',data.updatedAt-7200000,40,1)];
  assert.deepEqual(clean(ui.activity(data,'month','').items.map(r=>r.id)),['new']);
  assert.equal(ui.activity(data,'week','').totals.mb,100);
  data.router={...router,timezone:'America/New_York'};
  data.updatedAt=Date.parse('2026-11-01T10:00:00Z');
  data.transactions=[row('a','2026-11-01T01:00:00-04:00',110,0.5),row('b','2026-11-01T01:00:00-05:00',90,0.25)];
  assert.equal(ui.activity(data,'today','').buckets[1].mb,200);
});

test('the chart, cards and details share filters and retain the current balance',async t=>{
  const {mount,$,all,click,metrics,segment,network,calls}=fixture(t);
  await mount();
  assert.deepEqual(metrics(),['25.75','2.10 GB','MYR 1.10']);
  assert.match(all('.yw-metric')[2].textContent,/MYR 0.75 pending/);
  assert.equal($('#yw-period').value,'month');
  assert.equal(all('.yw-tx').length,4);
  assert.equal(all('.yw-network').length,2);
  assert.match($('.yw-model').textContent,/Study <West>/);
  assert.equal($('west'),null);
  segment('period','today');network('shared');
  assert.deepEqual(metrics(),['25.75','550 MB','MYR 0.20']);
  assert.equal(all('#yw-bars button').length,24);
  segment('metric','earned');
  assert.match($('#yw-readout').textContent,/00:00.*500 MB.*MYR 0.20/);
  click('#yw-bars [data-i="8"]');
  assert.match($('#yw-readout').textContent,/08:00.*50 MB/);
  click('#yw-transactions');
  assert.equal($('#yw-period').value,'today');
  assert.equal($('#yw-network').value,'shared');
  assert.equal(all('.yw-tx').length,2);
  assert.equal($('.yw-metric'),null);
  click('.yw-tx');
  const facts=all('dialog dd').map(node=>node.textContent);
  assert.equal(facts[0],'pending');
  assert.match(facts[1],/17 Apr 2026.*08:00/);
  assert.deepEqual(facts.slice(2),['Study','Wi-Fi session','Pending','50 MB','-0.50','MYR 0.75']);
  click('dialog [data-yw=close]');
  click('[data-yw=overview]');network('other');
  assert.deepEqual(metrics(),['25.75','250 MB','MYR 0.00']);
  assert.deepEqual(calls.map(([a])=>a),['hostState','hostReport']);
});

test('pagination and a transaction detail retain the correct index and reset after a filter change',async t=>{
  const x=fixture(t);
  x.data.transactions=Array.from({length:13},(_,i)=>row('tx-'+i,now-i*1000,99,0.1));
  await x.mount();
  x.click('#yw-transactions');
  assert.equal(x.all('.yw-tx').length,10);
  x.click('[data-yw=next]');
  assert.equal(x.all('.yw-tx').length,3);
  x.click('.yw-tx');
  assert.equal(x.$('.yw-facts dd').textContent,'tx-10');
  x.click('dialog [data-yw=close]');
  assert.match(x.$('.yw-pager').textContent,/2 of 2/);
  x.segment('period','week');
  assert.match(x.$('.yw-pager').textContent,/1 of 2/);
});

test('shared balances, missing usage and unavailable earnings never become router-specific zeroes',async t=>{
  const x=fixture(t);
  x.data.scope='account';x.data.balance=null;
  x.data.transactions=[row('unknown',now,null,null)];
  await x.mount();
  assert.match(x.$('.yw-metric').textContent,/Account GIGA balance.*Shared across routers/);
  assert.deepEqual(x.metrics(),['—','—','—']);
  x.click('.yw-tx');
  assert.equal(x.all('dialog dd').at(-1).textContent,'—');
});

test('an unrelated router cannot supply the currency for this router',async t=>{
  const x=fixture(t);
  x.data.transactions.unshift(row('unrelated',now,800,55,{currency:'USD',hotspotId:'foreign'}));
  await x.mount();
  assert.equal(x.metrics()[2],'MYR 1.10');
});

test('offline reporting, retry, no history and no activity for this period are distinct',async t=>{
  const x=fixture(t),report=x.service.hostReport;
  x.service.hostReport=()=>{throw Error('offline')};
  await x.mount();
  assert.match(x.$('#host').textContent,/Couldn’t load activity/);
  assert.deepEqual(x.metrics(),[]);
  x.service.hostReport=report;x.data.transactions=[];
  x.click('#yw-retry');await tick();
  assert.equal(x.$('.yw-empty').textContent,'No transactions yet');
  x.data.transactions=[row('yesterday',now-86400000,290,1)];
  await x.ui.refresh();x.segment('period','today');
  assert.equal(x.$('.yw-empty').textContent,'No activity for this period');
  assert.equal(x.$('#yw-bars'),null);
});

test('a foreign account can switch identities without viewing ownership details or creating a duplicate',async t=>{
  const x=fixture(t);
  x.data.account=visitor;x.data.state='foreign';
  await x.mount();
  assert.deepEqual(x.calls.map(([a])=>a),['hostState']);
  assert.ok(x.$('#yw-switch')&&x.$('#yw-help'));
  assert.equal(x.$('#yw-create, #yw-manage, .yw-tx'),null);
  assert.doesNotMatch(x.d.body.textContent,/Alex|Garden|25\.75/);
  x.click('#yw-switch');await tick();
  assert.equal(x.all('[data-provider]').length,4);
  x.click('[data-provider=Google]');await tick();
  assert.ok(x.$('#yw-manage'));
  assert.deepEqual(x.calls.map(([a])=>a),['hostState','hostLogout','hostLogin','hostState','hostReport']);
});

test('only a new social identity needs consent and mobile verification, with no code in the RPC',async t=>{
  const x=fixture(t);
  x.data.account=null;x.data.state='signedOut';
  await x.mount();
  assert.match(x.$('#yw-title').textContent,/Sign in to Smarter WiFi/);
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

test('a delayed report cannot restore details or balances after signing out',async t=>{
  const x=fixture(t);
  await x.mount();
  let resolve;
  const old=structuredClone(x.data);
  x.service.hostReport=()=>new Promise(done=>{resolve=done});
  const pending=x.ui.refresh();await tick();
  assert.equal(x.$('.yw-tx, .yw-metric, .yw-facts, #yw-bars'),null);
  x.click('[data-yw=account]');x.click('#yw-logout');await tick();
  resolve(old);await pending;
  assert.deepEqual(x.events,['signed out']);
  assert.ok(x.$('#yw-signin'));
  assert.doesNotMatch(x.d.body.textContent,/Alex|Garden|25\.75/);
  assert.equal(x.$('dialog, .yw-tx, .yw-metric'),null);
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

for(const change of ['foreign','mismatched identity','access denied','offline','idle'])test('refresh clears a stale transaction dialog on '+change,async t=>{
  const x=fixture(t);
  await x.mount();
  x.click('.yw-tx');
  assert.equal(x.$('.yw-facts dd').textContent,'pending');
  if(change==='foreign'||change==='idle')x.data.state=change;
  if(change==='mismatched identity')x.service.hostReport=()=>({...x.data,account:visitor});
  if(change==='access denied')x.service.hostReport=()=>({ok:false,error:'access_denied'});
  if(change==='offline')x.service.hostReport=()=>{throw Error('offline')};
  await x.ui.refresh();
  assert.equal(x.$('.yw-facts, .yw-tx, .yw-metric'),null);
});

test('editing approved users is isolated from router settings and the activity ledger',async t=>{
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
