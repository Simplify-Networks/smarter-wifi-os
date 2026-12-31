// The production LuCI RPC adapter against one local synchronous transport.
// No browser, network or router access is required.
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const source=fs.readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/registration.js'),'utf8');
const factory=new Function('baseclass','rpc','L','location','fetch',source);

function fixture(location='https://router.invalid'){
  const ctx={calls:[],session:'a'.repeat(32),reveals:0};
  const rpc={
    getSessionID:()=>ctx.session,
    declare(config){
      assert.equal(config.object,'simplify.registration');
      assert.equal(config.method,'call');
      assert.deepEqual(config.params,['action','params']);
      return async(action,params)=>{
        ctx.calls.push([action,params]);
        return ctx.reply(action,params);
      };
    }
  };
  ctx.request=factory({extend:x=>x},rpc,{},new URL(location),()=>{ctx.reveals++;throw Error()}).request;
  return ctx;
}
const profile={provider:'Google',newUser:false,registered:false};
const summary={ok:true,state:'completed',canContinue:false,account:{provider:'Google',name:'Amira Lee'},
  router:{name:'Lab',model:'VM',timezone:'Asia/Kuala_Lumpur'},
  networks:[{hotspotId:'one',ssid:'Lab',bands:['2.4GHz','5GHz'],access:'Public',pricing:'Free',
    approved:[],price:0,currency:'MYR'}]};
const report={...summary,updatedAt:1800000000000,
  usage:[{hotspotId:'one',hourly:Array(24).fill(2),daily:Array(31).fill(48)}]};

for(const url of ['https://router.invalid','http://192.168.1.1']){
  test('host RPC limits metadata and never requests draft credentials on '+url,async()=>{
    const ctx=fixture(url);
    ctx.reply=()=>({...report,setupId:'private',credential:'private',password:'private',
      account:{...report.account,token:'private'},router:{...report.router,serial:'private'},
      networks:[{...report.networks[0],password:'private',radios:[]}],
      balance:99,transactions:[{earnings:123}],usage:[{...report.usage[0],giga:88,receipt:'private'}]});
    assert.deepEqual(await ctx.request('hostLogin',profile),summary);
    assert.deepEqual(await ctx.request('hostState'),summary);
    assert.deepEqual(await ctx.request('hostUsage'),report);
    assert.equal((await ctx.request('hostReport')).ok,false);
    assert.equal(ctx.calls.length,3);
    const policy={hotspotId:'one',access:'Private',pricing:'Free',approved:['Mei']};
    await ctx.request('hostPolicy',policy);
    assert.deepEqual(ctx.calls.at(-1),['hostPolicy',policy]);
    ctx.reply=()=>({ok:true,state:'signedOut',canContinue:false,networks:[],router:summary.router,account:null});
    assert.equal((await ctx.request('hostLogout')).state,'signedOut');
    assert.equal(ctx.reveals,0);
  });
}

test('host RPC rejects caller-specified router or session and strips stale responses',async()=>{
  const ctx=fixture();
  for(const [action,p] of [['hostUsage',{router:'other'}],['hostContinue',{ticket:'other'}],
      ['hostPolicy',{owner:'other'}],['hostLogin',{...profile,sid:'other'}]]){
    assert.equal((await ctx.request(action,p)).ok,false);
  }
  assert.equal(ctx.calls.length,0);
  ctx.reply=()=>{ctx.session='b'.repeat(32);return report};
  assert.deepEqual(await ctx.request('hostUsage'),{ok:false,error:'invalid_device'});
  ctx.session='0'.repeat(32);
  assert.equal((await ctx.request('hostState')).ok,false);
  assert.equal(ctx.calls.length,1);
  const remote=fixture('http://host.example.com');
  assert.equal((await remote.request('hostUsage')).ok,false);
  assert.equal(remote.calls.length,0);
});

test('only continuation can return a single-use mock wizard token',async()=>{
  const ctx=fixture();
  const timing={ok:true,state:'awaiting',ticket:'sample-ticket',mockTicket:'sample-ticket',expiresIn:560,
    interval:5,retryAfter:3};
  ctx.reply=()=>({...timing,setupId:'private',loginUrl:'private',session:'private'});
  assert.deepEqual(await ctx.request('hostContinue'),timing);
  assert.deepEqual(await ctx.request('hostState'),{ok:true,state:'awaiting'});
});
