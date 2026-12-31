'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const source=file=>fs.readFileSync(path.resolve(__dirname,'../files/www/luci-static',file),'utf8');
const model=new Function('baseclass',source('resources/simplify/diagnostic.js'))({extend:methods=>methods});

async function fixture(writeText){
  const events=Array.from({length:17},(_,n)=>'Dec 20 12:01:00 2026\tlocal0.info\trouter\tEvent '+n);
  events.push('Dec 20 12:02:00 2026\tlocal0.info\trouter\tSessionID=SHOULD_NOT_LEAK');
  events.push('Dec 20 12:03:00 2026\tlocal0.warn\tother\tFiltered away');
  const el={},$=id=>{
    if(id==='log-search'&&!el.logs.innerHTML)return null;
    return el[id]??={isConnected:true,value:'',select(){this.selected=true}};
  };
  let ready;
  const sw={$,icon:()=>'',h:String,link:()=>'',state(){},start(read){ready=read();return read}};
  const net={statusCard:()=>'',stat:()=>'',option:()=>''};
  const luci={require:async name=>name==='fs'?{exec:async()=>({code:0,stdout:events.join('\n')})}:model};
  new Function('SW','NetSettings','L','location','navigator','window','setInterval',source('simplify/logs.js'))(
    sw,net,luci,{protocol:'https:'},{clipboard:{writeText}},{addEventListener(){}},()=>0);
  await ready;
  $('log-source').value='router';
  $('log-source').onchange();
  return $;
}

test('Log copy includes all filtered pages, only masked display data and no hidden fields',async()=>{
  const writes=[],$=await fixture(text=>writes.push(text));
  assert.equal(writes.length,0);
  await $('log-copy').onclick();
  assert.equal(writes[0].split('\n').length,18);
  assert.match(writes[0],/^Dec 20 12:02:00 2026\trouter\tinfo\tSensitive details hidden/);
  assert.doesNotMatch(writes[0],/SHOULD_NOT_LEAK|Filtered away|local0/);
  assert.match($('log-copy-status').textContent,/Copied 18 events/);
  $('log-search').value='missing';
  $('log-search').oninput();
  assert.equal($('log-copy').disabled,true);
  await $('log-copy').onclick();
  assert.equal(writes.length,1);
});

test('Denied clipboard permission offers selected plain text and clears it on filter changes',async()=>{
  const $=await fixture(()=>Promise.reject(new Error('Permission denied')));
  await $('log-copy').onclick();
  const field=$('log-copy-text');
  assert.equal(field.selected,true);
  assert.equal(field.hidden,false);
  assert.doesNotMatch(field.value,/SHOULD_NOT_LEAK|Filtered away/);
  assert.match($('log-copy-status').textContent,/Clipboard unavailable/);
  $('log-reset').onclick();
  assert.equal(field.hidden,true);
  assert.equal(field.value,'');
});
