'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const read=name=>require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../files/'+name),'utf8');
const source=read('www/luci-static/resources/simplify/diagnostic.js');
const {checks,events,filter}=new Function('baseclass',source)({extend:v=>v});
const tools='usr/libexec/smarterwifi-diagnostics';
const report='gateway yes\ndns yes\nwifi yes\nfirewall yes\n';
const dump={interface:['lan','wan'].map((name,i)=>({interface:name,up:true,l3_device:'eth'+i,
  'ipv4-address':[{address:i?'10.0.2.15':'192.168.1.1'}]}))};
test('six independent local checks distinguish success, failure and unavailable readings',()=>{
  const good=checks(dump,report);
  assert.equal(good.length,6);assert.ok(good.every(v=>v.ok));
  assert.match(good[1].note,/10\.0\.2\.15/);
  const bad=structuredClone(dump);bad.interface[1].up=false;
  const result=checks(bad,'gateway no\ndns unknown\nfirewall no\nwifi yes');
  assert.deepEqual(result.map(v=>v.ok),[true,false,false,null,true,false]);
  assert.ok(checks(null,null).every(v=>v.ok===null));
});
test('raw interface strings and untrusted probe output never become diagnostic text',()=>{
  const bad=structuredClone(dump);
  bad.interface[1].l3_device='<b>example</b>';
  bad.interface[0]['ipv4-address'][0].address='sensitive';
  const output=checks(bad,report.replace('yes','yes sensitive'));
  assert.doesNotMatch(JSON.stringify(output),/example|sensitive/);
  assert.equal(output[0].ok,false);assert.equal(output[2].ok,null);
});
test('OpenWrt helpers have distinct roles and reject additional parameters before executing',()=>{
  const acl=JSON.parse(read('usr/share/rpcd/acl.d/luci-app-simplify-diagnostics.json'));
  for(const [key,path] of [['diagnostics',tools],['logs',tools+'-logs']]){
    const role=acl['luci-app-simplify-'+key];
    assert.equal(role.write,undefined);assert.deepEqual(role.read.file,{['/'+path]:['exec']});
    assert.deepEqual(role.read.ubus.file,['exec']);
    assert.throws(()=>execFileSync('/bin/sh',['-c',read(path),'helper','ignored']));
  }
});
const sample='Sat Dec 26 13:09:10 2026 ';
function sanitized(records){
  const helper=read(tools+'-logs').replace('/sbin/logread -l 120','/bin/cat');
  return execFileSync('/bin/bash',['-c',helper],{input:records.map(r=>sample+r).join('\n')+'\n',encoding:'utf8'});
}
test('the helper masks sensitive content before transport and trims output',()=>{
  const raw=sanitized([
    'daemon.notice netifd: Device disconnected 02:11:23:45:67:89 from 192.168.1.22',
    'daemon.warn dnsmasq[96]: DNS server failed at 2001:db8::1',
    'authpriv.info dropbear[223]: Sign-in failed for hidden-ident',
    'daemon.err service: password=hidden-detail',
    'daemon.info foo: '+('a'.repeat(480))
  ]);
  assert.doesNotMatch(raw,/hidden-(ident|detail)|192\.168|02:11|2001:db8/);
  const rows=events(raw);
  assert.equal(rows.length,5);assert.equal(rows[0].message.length,260);
  assert.equal(rows[2].message,'Sign-in attempt rejected');
  assert.equal(rows[3].source,'dnsmasq');
  assert.equal(filter(rows,'DNS SERVER','warning','dnsmasq').length,1);
  assert.equal(filter(rows,'.*','','').length,0);
  assert.equal(filter(rows,'','error','').length,1);
});
test('newest entries first, bounded parsing, no raw invalid lines in errors',()=>{
  const line=i=>'Dec 26 13:09:10 2026\tdaemon.info\trouter\tmessage '+i+'\n';
  const rows=events(Array.from({length:130},(_,i)=>line(i)).join(''));
  assert.equal(rows.length,120);assert.equal(rows[0].message,'message 129');
  assert.equal(rows.at(-1).message,'message 10');
  assert.deepEqual(events(''),[]);
  assert.throws(()=>events('private details'),/format unavailable/);
  assert.throws(()=>events('X'.repeat(50001)),/Unexpected/);
  assert.equal(events(line('cookie value'))[0].message,'Sensitive details hidden');
});
