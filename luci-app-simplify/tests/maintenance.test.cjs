'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const path=require('node:path');
const code=require('node:fs').readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/maintenance.js'),'utf8');
const factory=new Function('baseclass','rpc','fs','L','location','fetch','globalThis','crypto',code);
const image='/tmp/firmware.bin',archive='/tmp/backup.tar.gz';
const upgrade='/sbin/sysupgrade',report='/usr/libexec/smarterwifi-stage';
const dry=upgrade+' --test '+image,keep=upgrade+' '+image,reset=upgrade+' -n '+image;
const restore=upgrade+' --restore-backup '+archive,reboot='/sbin/reboot',list=upgrade+' --list-backup';
const paths=['/etc/uci-defaults/10_disable_services','/etc/config/system'];
const sum='000afe'+'17'.repeat(29),other='b'.repeat(64);
const valid=new Blob([Uint8Array.of(31,139,0,23)]);
const commands=[keep,reset,restore,reboot];

function fixture(){
  const x={
    sid:'ad'.repeat(16),env:{cgi_base:'/cgi-bin'},location:new URL('https://router.invalid/cgi-bin/luci/admin/simplify/firmware'),
    events:[],requests:[],progress:[],denied:new Set(),removed:[],pending:{},staged:'empty',
    info:{tmp:{free:32768},memory:{available:16*1024*1024,total:64*1024*1024}},
    result:{valid:true,allow_backup:true},names:paths.map(p=>p.slice(1)).join('\n')+'\n',
    listing:paths[1]+'\n',reply:{size:valid.size,sha256sum:sum},backup:valid,
    actions(){return this.events.filter(e=>commands.includes(e))}
  };
  const handlers={
    'system.board':()=>({release:{version:'25.12.7'}}),
    'system.info':()=>x.info,
    'session.access':(...args)=>({access:!x.denied.has(args.join(' '))}),
    'uci.changes':()=>({changes:x.pending}),
    'system.validate_firmware_image':file=>{x.checked=file;return x.result}
  };
  const rpc={getSessionID:()=>x.sid,declare:({object,method,nobatch,reject})=>{
    const key=object+'.'+method;
    assert.equal(nobatch,true);assert.equal(reject,true);assert.ok(handlers[key]);
    return async(...args)=>{x.events.push(key);return handlers[key](...args)};
  }};
  const fs={
    async exec(cmd,args){
      const line=[cmd,...args].join(' ');
      x.events.push(line);
      if(x.disconnect===line)throw Error('private transport detail');
      if(x.fail===line)return {code:1,stderr:'private command detail'};
      if(cmd===report)return {code:0,stdout:x.staged+'\n'};
      if(line===list)return {code:0,stdout:x.listing};
      if(line==='/bin/tar -tzf '+archive)return {code:0,stdout:x.names};
      if(line===dry)x.afterTest?.();
      if(line===dry||commands.includes(line))return {code:0};
      throw Error('Unexpected command');
    },
    async remove(name){
      x.removed.push(name);x.events.push('remove '+name);
      if(x.removeError)throw Error('private removal error');
      x.staged='empty';
    }
  };
  const fetch=async(url,opts)=>{
    x.requests.push({url,opts});x.events.push(url.pathname);
    if(url.pathname==='/cgi-bin/cgi-backup')return {ok:true,blob:async()=>x.backup};
    x.staged=sum;
    if(x.lostUpload)throw Error('private CGI detail');
    return {ok:true,json:async()=>x.reply};
  };
  const crypto={subtle:{digest:async(algorithm,bytes)=>{
    x.algorithm=algorithm;x.input=[...bytes];x.bytes=bytes;
    if(x.cryptoError)throw Error('private crypto detail');
    return Uint8Array.from(Buffer.from(sum,'hex')).buffer;
  }}};
  x.api=factory({extend:v=>v},rpc,fs,{env:x.env},x.location,fetch,{crypto},crypto);
  x.send=(options={action:'check'},kind='image',file=valid,digest=sum)=>
    x.api.transfer(kind,file,digest,options,m=>x.progress.push(m));
  x.upgrade=(keep=true)=>x.send({action:'upgrade',keep});
  x.restore=()=>x.send({action:'restore',paths},'archive');
  return x;
}

test('read live board, available operations, and deduplicated generated and router paths',async()=>{
  const x=fixture();
  x.listing+=x.listing;
  assert.deepEqual((await x.api.read('backup')).paths,[...paths].sort());
  x.denied.add('file '+reset+' exec');
  const view=await x.api.read('image');
  assert.equal(view.enabled,true);assert.equal(view.reset,false);
  assert.equal(view.device.release.version,'25.12.7');
  assert.deepEqual(view.paths,[]);
  x.denied.add('ubus system validate_firmware_image');
  assert.equal((await x.api.read('image')).enabled,false);
  assert.equal(x.requests.length,0);
});
test('SHA-256 formatting preserves leading zeroes and erases the input on success or failure',async()=>{
  const x=fixture();
  assert.equal(await x.api.digest(valid),sum);
  assert.equal(x.algorithm,'SHA-256');assert.deepEqual(x.input,[31,139,0,23]);
  assert.ok(x.bytes.every(n=>n===0));
  x.cryptoError=true;
  await assert.rejects(x.api.digest(valid));
  assert.ok(x.bytes.every(n=>n===0));
  assert.doesNotMatch(x.api.hint(new Error('private data')),/private/);
});
test('backup download uses a same-origin authenticated POST and rejects HTML, HTTP and foreign CGI bases',async()=>{
  const x=fixture();
  assert.equal(await x.api.download(),valid);
  const {url,opts}=x.requests[0];
  assert.equal(url.href,'https://router.invalid/cgi-bin/cgi-backup');
  assert.equal(opts.body.get('sessionid'),x.sid);assert.equal(opts.method,'POST');
  assert.equal(opts.mode,'same-origin');assert.equal(opts.credentials,'same-origin');
  assert.equal(opts.cache,'no-store');assert.equal(opts.redirect,'error');
  x.backup=new Blob(['<html>Sign in</html>']);
  await assert.rejects(x.api.download(),/gzip/);
  x.env.cgi_base='https://other.invalid';
  await assert.rejects(x.api.download());
  x.env.cgi_base='/cgi-bin';x.location.protocol='http:';
  await assert.rejects(x.api.download());
  await assert.rejects(x.send());
  assert.equal(x.requests.length,2);assert.deepEqual(x.events,['/cgi-bin/cgi-backup','/cgi-bin/cgi-backup']);
});
test('reject unsanctioned operations, empty files and invalid digests before contacting LuCI',async()=>{
  const x=fixture();
  for(const args of [[{action:'restore'}],[{action:'upgrade'},'archive'],[{action:'force'}],
    [{action:'check'},'unknown'],[undefined,'image',new Blob()],[undefined,'image',valid,'bad']]){
    await assert.rejects(x.send(...args));
  }
  assert.deepEqual(x.events,[]);
});
test('require LuCI permissions, clean UCI state, sufficient memory and exclusive upload area',async()=>{
  for(const block of ['ubus system validate_firmware_image','file '+dry+' exec','file '+image+' write',
    'file '+reset+' exec','ubus file remove','file '+report+' image exec','ubus uci changes']){
    const x=fixture();x.denied.add(block);
    await assert.rejects(x.upgrade(false),/permissions/);assert.equal(x.requests.length,0);
  }
  for(const change of [x=>x.pending={network:[['set']]},x=>x.pending=null,x=>x.info.tmp.free=4096,
    x=>x.info.memory.available=4096,x=>x.staged=other,x=>x.fail=report+' image']){
    const x=fixture();change(x);
    await assert.rejects(x.send());
    assert.equal(x.requests.length,0);assert.deepEqual(x.removed,[]);assert.deepEqual(x.actions(),[]);
  }
});
test('dry run only validates a fixed-path image and cleans it before returning',async()=>{
  const x=fixture();
  assert.deepEqual(await x.send(),{keep:true});
  const {url,opts}=x.requests[0];
  assert.equal(url.pathname,'/cgi-bin/cgi-upload');
  assert.equal(opts.body.get('sessionid'),x.sid);assert.equal(opts.body.get('filename'),image);
  assert.equal(opts.body.get('filedata').name,'firmware.bin');
  assert.equal(x.checked,image);assert.ok(x.events.includes(dry));
  assert.deepEqual(x.actions(),[]);assert.deepEqual(x.removed,[image]);
  x.result.allow_backup=false;
  assert.deepEqual(await x.send(),{keep:false});
  await assert.rejects(x.upgrade(),/retain/);assert.deepEqual(x.actions(),[]);
});
test('abort verification failures without forcing an image or exposing command details',async()=>{
  for(const change of [x=>x.reply.size++,x=>x.reply.sha256sum=other,x=>x.reply.failure=true,
    x=>x.result={valid:false,forcable:true},x=>x.fail=dry,x=>x.lostUpload=true]){
    const x=fixture();change(x);
    await assert.rejects(x.upgrade(),e=>!e.message.includes('private'));
    assert.deepEqual(x.actions(),[]);assert.deepEqual(x.removed,[image]);
  }
  const x=fixture();x.removeError=true;
  await assert.rejects(x.send(),/temporary upload/);
  x.removeError=false;x.staged='empty';
  assert.deepEqual(await x.send(),{keep:true});
});
test('explicit upgrade repeats verification, skips double-counting the staged size and keeps firmware for sysupgrade',async()=>{
  for(const keepConfig of [true,false]){
    const x=fixture();await x.send();
    x.afterTest=()=>{x.info.tmp.free=4096};
    assert.deepEqual(await x.upgrade(keepConfig),{started:true});
    assert.equal(x.requests.length,2);assert.equal(x.events.filter(e=>e===dry).length,2);
    assert.deepEqual(x.actions(),[keepConfig?keep:reset]);
    assert.deepEqual(x.removed,[image]);assert.equal(x.staged,sum);
  }
});
test('recheck pending changes, permissions, session and digest before committing',async()=>{
  for(const change of [x=>x.pending={system:[['set']]},x=>x.sid='bc'.repeat(16),
    x=>x.denied.add('ubus file remove'),x=>x.staged=other]){
    const x=fixture();x.afterTest=()=>change(x);
    await assert.rejects(x.upgrade());
    assert.deepEqual(x.actions(),[]);assert.deepEqual(x.removed,x.staged===other?[]:[image]);
  }
});
test('refuse overlapping maintenance and do not retry or delete upon lost upgrade acknowledgement',async()=>{
  const x=fixture();x.disconnect=keep;
  const attempted=assert.rejects(x.upgrade(),/disconnected/);
  await assert.rejects(x.restore(),/Wait/);
  await attempted;
  assert.deepEqual(x.actions(),[keep]);assert.deepEqual(x.removed,[]);assert.equal(x.staged,sum);
  const y=fixture();y.fail=keep;
  await assert.rejects(y.upgrade(),/could not start/);
  assert.deepEqual(y.removed,[image]);
});
test('restore checks the exact archive listing, removes the upload and reboots only after successful restore',async()=>{
  const x=fixture();
  assert.deepEqual(await x.restore(),{started:true});
  assert.equal(x.requests[0].opts.body.get('filename'),archive);
  assert.deepEqual(x.actions(),[restore,reboot]);
  assert.deepEqual(x.events.slice(-4),[restore,report+' archive','remove '+archive,reboot]);
  assert.deepEqual(x.removed,[archive]);
  assert.ok(x.events.includes(list));assert.equal(x.checked,undefined);
});
test('abort restore on mismatched order, foreign paths, missing grants, tar failure or changed router list',async()=>{
  for(const change of [x=>x.names+='etc/other\n',x=>x.names=x.names.trim().split('\n').reverse().join('\n'),
    x=>x.listing='/etc/other\n',x=>x.fail='/bin/tar -tzf '+archive,x=>x.fail=list]){
    const x=fixture();change(x);
    await assert.rejects(x.restore());assert.deepEqual(x.removed,[archive]);assert.deepEqual(x.actions(),[]);
  }
  for(const denied of [reboot,restore,'/bin/tar -tzf '+archive]){
    const x=fixture();x.denied.add('file '+denied+' exec');
    await assert.rejects(x.restore(),/permissions/);assert.equal(x.requests.length,0);
  }
});
test('distinguish failed restore, uncertain restore and unconfirmed reboot without automatic retries',async()=>{
  const x=fixture();x.fail=restore;
  await assert.rejects(x.restore(),/Restore failed/);
  assert.deepEqual(x.actions(),[restore]);assert.deepEqual(x.removed,[archive]);
  const y=fixture();y.disconnect=restore;
  await assert.rejects(y.restore(),/disconnected/);
  assert.deepEqual(y.actions(),[restore]);assert.deepEqual(y.removed,[]);
  const z=fixture();z.disconnect=reboot;
  await assert.rejects(z.restore(),/restart was not confirmed/);
  assert.deepEqual(z.actions(),[restore,reboot]);assert.deepEqual(z.removed,[archive]);
});
test('withhold backup lists and archive controls when the list operation is denied',async()=>{
  const x=fixture();x.denied.add('file '+list+' exec');
  await assert.rejects(x.api.read('backup'));
  const view=await x.api.read('archive');
  assert.equal(view.enabled,false);assert.deepEqual(view.paths,[]);
  await assert.rejects(x.restore());
  assert.ok(!x.events.includes(list));assert.deepEqual(x.requests,[]);
});
test('reject missing or anonymous sessions before sending any files',async()=>{
  for(const sid of ['', '0'.repeat(32)]){
    const x=fixture();x.sid=sid;
    await assert.rejects(x.send());
    await assert.rejects(x.api.download());
    assert.deepEqual(x.requests,[]);
    assert.deepEqual(x.actions(),[]);
  }
});
