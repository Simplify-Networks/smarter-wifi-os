'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const src=name=>fs.readFileSync(path.resolve(__dirname,'../files/www/luci-static/simplify',name+'.js'),'utf8');
const {snapshot,tiles,answer}=new Function(src('claudia-answers')+'\nreturn ClaudiaAnswers;')();
const router={uptime:3671,memory:{total:1000,used:600},load:[1.3],warnings:[],wifi:[{up:true,band:'5 GHz',ssid:'SSID_PRIVATE'}]};
const wan={up:true,default4:true,rxBytes:2048,txBytes:1024};
const clients={warnings:[],devices:[{name:'NAME_PRIVATE',ip:'IP_PRIVATE',mac:'MAC_PRIVATE',status:'associated',signal:-72,band:'5 GHz'},
  {status:'lease'},{status:'cached'},{status:'reachable'}]};
const data=snapshot(router,wan,{rx:83000000,tx:500000},clients);
const ask=q=>answer(q,null,data);
test('Claudia uses WAN measurements and distinguishes route from public internet',()=>{
  assert.match(ask('Am I online?').text,/Public internet access is untested/);
  assert.match(ask('What is my speed?').text,/83 Mbps/);
  assert.match(ask('Upload rate?').text,/500 Kbps/);
  assert.match(ask('How much data?').text,/3 KiB/);
  assert.match(ask('How long has my router been running?').text,/1h 1m/);
  assert.match(ask('RAM usage').text,/60%/);
  assert.match(ask('CPU load').text,/1\.30/);
  assert.match(answer('WAN link','',snapshot(router,{up:false})).text,/down/);
});
test('Claudia counts associations and reachable neighbours, excludes cached and leased devices',()=>{
  assert.equal(data.total,2);
  assert.equal(data.wireless,1);
  assert.equal(data.lan,1);
  assert.equal(ask('Wi-Fi signal').topic,'signal');
  assert.match(ask('Wi-Fi signal').text,/-72 dBm/);
  assert.match(ask('Wi-Fi bands').text,/5 GHz/);
  assert.doesNotMatch(JSON.stringify(ask('Who’s connected?')),/_PRIVATE/);
});
test('Unavailable readings never become fabricated rates or client counts',()=>{
  const partial=snapshot({...router,warnings:['network.interface.dump'],uptime:null},null,null,null);
  assert.equal(partial.link,'Unknown');
  assert.equal(partial.total,null);
  for(const field of ['uptime','signal','usage','down','upload'])assert.equal(partial[field],'—');
  assert.match(answer('Download rate','',partial).text,/two valid/);
  assert.match(answer('Who is connected?','',partial).text,/unavailable/);
  assert.equal(snapshot(router,wan,{rx:0,tx:0},clients).down,'0 bps');
});
test('Metric and follow-up prompts have explicit topics, no prompt echo or embedded secrets',()=>{
  const prompts=new Set();
  for(const tab of ['overview','usage']){
    const cards=tiles(tab,data);
    assert.equal(cards.length,6);
    cards.forEach(c=>prompts.add(c.question));
  }
  for(const q of prompts){
    const reply=ask(q);
    assert.notEqual(reply.topic,'help',q);
    assert.doesNotMatch(JSON.stringify(reply),/_PRIVATE|undefined/);
    reply.suggestions.forEach(v=>prompts.add(v));
  }
  assert.match(ask('My password is DO_NOT_ECHO').text,/Keep passwords out/);
  assert.doesNotMatch(JSON.stringify(ask('My password is DO_NOT_ECHO')),/DO_NOT_ECHO/);
  assert.equal(answer('what next','wifi',data).topic,'password');
  assert.equal(ask('mesh status').action.route,'mesh');
  assert.equal(ask('SIM status').action.route,'mobile');
});
test('Claudia explains the sidebar setup flow without starting it or linking to Internet sharing',()=>{
  for(const question of ['How do I set up Smarter WiFi?', 'Create Smarter Wi-Fi', 'SmarterWiFi']){
    const reply=ask(question);
    assert.equal(reply.topic,'setup');
    assert.equal(reply.action,null);
    assert.match(reply.text,/sidebar.*Smarter WiFi.*Your Smarter WiFi.*Ask Claudia.*Sign in.*Create Smarter WiFi.*bands.*Save & Apply/);
    assert.equal(answer('What next?',reply.topic,data).topic,'bands');
  }
  assert.equal(ask('Smarter WiFi OS admin password').topic,'admin');
  assert.ok(ask('Guest Wi-Fi').suggestions.some(q=>ask(q).topic==='setup'));
  for(const question of ['Internet sharing','How do I share my connection?','How much can I earn?']){
    assert.doesNotMatch(JSON.stringify(ask(question)),/sharing|earnings/i);
  }
});
test('Administrator and Wi-Fi password questions lead to separate screens',()=>{
  for(const q of ['How do I change my admin password?','Reset the router login password','Root credentials','Change LuCI username','OpenWrt password']){
    const r=ask(q);
    assert.equal(r.topic,'admin',q);
    assert.deepEqual(r.action,{route:'system',tab:'account',label:'Open Account'});
    assert.match(r.text,/Keep passwords out of chat/);
  }
  assert.doesNotMatch(JSON.stringify(ask('My admin password is DO_NOT_ECHO')),/DO_NOT_ECHO/);
  assert.equal(ask('Change my router’s Wi-Fi password').action.route,'wifi');
  assert.equal(ask('Guest Wi-Fi password').action.route,'guest');
});

test('Maintenance, time sync and host diagnostics point to their own system tabs',()=>{
  for(const [q,topic,tab] of [
    ['How do I restart the router?','restart','maintenance'],['Reboot','restart','maintenance'],
    ['Reset to factory settings','reset','maintenance'],['Use device time','clock','general'],
    ['Sync clock with browser','clock','general'],['Ping my gateway','host','diagnostics'],
    ['Traceroute','host','diagnostics'],['Run a DNS lookup','host','diagnostics']
  ]){
    const r=ask(q);
    assert.equal(r.topic,topic,q);
    assert.equal(r.action.route,'system');
    assert.equal(r.action.tab,tab);
    assert.ok(r.suggestions.every(v=>v&&ask(v).topic!=='help'));
  }
  assert.match(ask('Factory reset').text,/erases/);
  assert.equal(ask('Restart the internet connection').action.route,'internet');
  assert.equal(ask('How long since the last reboot?').topic,'uptime');
  assert.equal(ask('Copy filtered logs').action.route,'logs');
  assert.equal(ask('Run checks').action.route,'diagnostics');
});
