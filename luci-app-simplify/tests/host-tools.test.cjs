'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const file=require('node:path').resolve(__dirname,'../files/www/luci-static/simplify/host-tools.js');
const source=require('node:fs').readFileSync(file,'utf8');

function fixture({protocol='https:',link=true,grant=true,output='Sample reply'}={}){
  const calls=[],checks=[];
  const ui={};
  for(const id of ['tool','target','status','tip','output','run']){
    ui[id]={classList:{toggle(){}},focus(){},removeAttribute(){},setAttribute(){}};
  }
  const form={
    querySelector:id=>ui[id.slice(6)],
    querySelectorAll:()=>[ui.tool,ui.target,ui.run]
  };
  const rpc={
    getSessionID:()=>'a'.repeat(32),
    declare:spec=>{
      assert.equal(spec.object,'session');
      assert.equal(spec.method,'access');
      return async(...args)=>{checks.push(args);return {access:grant}};
    }
  };
  const fs={exec_direct:async(...args)=>{calls.push(args);return output}};
  const L={require:async name=>({rpc,fs})[name]};
  const app=new Function('document','NetSettings','location','L',source+'\nreturn HostTools;')(
    {getElementById:()=>form},{adminLink:()=>link?'link':''},{protocol},L);
  app.mount();
  const submit=(tool,target)=>{
    ui.tool.value=tool;
    ui.target.value=target;
    return form.onsubmit({preventDefault(){}});
  };
  return {ui,calls,checks,submit};
}

test('Host tests are manual, bounded, and use LuCI diagnostics argument arrays',async()=>{
  const {calls,checks,submit}=fixture();
  assert.equal(calls.length,0);
  await submit('ping','localhost');
  await submit('trace','2001:db8::1');
  await submit('dns','router.lan');
  assert.deepEqual(calls,[
    ['ping',['-4','-c','3','-W','1','localhost'],'text',false,true],
    ['traceroute',['-6','-q','1','-w','1','-n','-m','12','2001:db8::1'],'text',false,true],
    ['nslookup',['router.lan'],'text',false,true]
  ]);
  assert.ok(checks.some(([scope,path,method])=>scope==='file'&&path==='/usr/bin/nslookup'&&method==='exec'));
});

test('Reject invalid hosts, options and unsupported tools before RPC',async()=>{
  const {submit,checks,calls,ui}=fixture();
  for(const target of ['','-v','1.2.3.4:80','https://example.org','999.0.0.1','a..b','a'.repeat(64),'::1%eth0','foo bar','host/32','127.1']){
    await submit('ping',target);
    assert.match(ui.status.textContent,/Enter one/);
  }
  await submit('other','127.0.0.1');
  assert.equal(checks.length,0);
  assert.equal(calls.length,0);
});

test('Require HTTPS, a permitted LuCI diagnostics page and executable access',async()=>{
  for(const opts of [{protocol:'http:'},{link:false},{grant:false}]){
    const {submit,calls,ui}=fixture(opts);
    if(ui.run.disabled!==true)await submit('trace','127.0.0.1');
    assert.equal(calls.length,0);
    assert.match(ui.status.textContent,/access/);
  }
});

test('Render bounded plain text, prevent duplicate runs and clear stale output',async()=>{
  const {submit,calls,ui}=fixture({output:'<b>text</b>'+'a'.repeat(15000)});
  await Promise.all([submit('ping','127.0.0.1'),submit('ping','127.0.0.1')]);
  assert.equal(calls.length,1);
  assert.equal(ui.output.textContent.length,12288);
  assert.match(ui.output.textContent,/^<b>text/);
  assert.match(ui.status.textContent,/truncated/);
  assert.equal(ui.run.disabled,false);
  ui.target.oninput();
  assert.equal(ui.output.hidden,true);
  assert.equal(ui.output.textContent,'');
});
