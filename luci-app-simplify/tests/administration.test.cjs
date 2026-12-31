'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs'),{resolve}=require('node:path');
const src=file=>readFileSync(resolve(__dirname,'../files/www/luci-static',file+'.js'),'utf8');
const panel=new Function(src('simplify/admin-panel')+';return AdminPanel')();
const build=new Function('baseclass','rpc','fs','location',src('resources/simplify/administration'));
function fixture(){
  const f={seen:[],deny:'',pending:{},sid:'a'.repeat(32),account:'root',mounts:'/dev/root / ext4 rw',parts:'',when:0};
  const rpc={getSessionID:()=>f.sid,declare:({method,nobatch,reject})=>async(...args)=>{
    assert.ok(nobatch&&reject);
    f.seen.push(method);
    if(method==='access')return {access:args[2]!==f.deny};
    if(method==='changes'){if(f.swap)f.sid='b'.repeat(32);return {changes:f.pending}}
    if(method==='login'){
      assert.equal(args[0],'root');assert.equal(args[2],5);
      return {data:{username:f.account}};
    }
    if(method==='setPassword'){assert.equal(args[0],'root');return {result:true}}
    if(method==='setLocaltime')return {result:f.when=args[0]};
    if(method==='getUnixtime')return {result:f.when};
    if(method==='reboot'){if(f.connectionLost)throw new Error('unsafe details');return {result:0}}
    assert.fail(method);
  }};
  f.location={protocol:'https:'};
  f.api=build({extend:m=>m},rpc,{read:async p=>p==='/proc/mtd'?f.parts:f.mounts},f.location);
  return f;
}
test('validation keeps secret material out of field errors',()=>{
  for(const [a,b,c,field] of [['','abcdefgh','abcdefgh','current'],['abc','short','short','new'],['abcdefgh','abcdefgh','abcdefgh','new'],['old','abcdefgh','abc','confirm'],['old','abcdefgh\r','abcdefgh\r','new'],['old','🙂'.repeat(33),'','new']]){
    const err=panel.problem(a,b,c);
    assert.equal(err[0],field+'-password');
    assert.doesNotMatch(err[1],/abcdefgh/);
  }
  assert.equal(panel.problem('','new-sample','new-sample',true),null);
  assert.ok(panel.valid('maintenance')&&!panel.valid('other'));
});
test('only HTTPS and authorised sessions can make administrative changes',async()=>{
  for(const variant of ['http','anonymous','rotation','pending','denied']){
    const f=fixture();
    if(variant==='http')f.location.protocol='http:';
    if(variant==='anonymous')f.sid='0'.repeat(32);
    if(variant==='rotation')f.swap=true;
    if(variant==='pending')f.pending={network:[['set']]};
    if(variant==='denied')f.deny='reboot';
    await assert.rejects(f.api.run('restart','root'));
    assert.ok(!f.seen.includes('reboot'));
  }
});
test('only verified administrator can replace an existing password in the UI',async()=>{
  for(const variant of ['nonroot','wrong','denied','invalid']){
    const f=fixture();
    if(variant==='wrong')f.account=null;
    if(variant==='denied')f.deny='setPassword';
    await assert.rejects(f.api.run('password',variant==='nonroot'?'user':'root','old-sample',variant==='invalid'?'short':'new-sample'));
    assert.ok(!f.seen.includes('setPassword'));
  }
  const f=fixture();
  await f.api.run('password','root','old-sample','new-sample');
  assert.deepEqual(f.seen.slice(-2),['login','setPassword']);
});
test('manual sync verifies the time and uncertain reboot is never retried',async()=>{
  const f=fixture();
  await f.api.run('sync','root');
  assert.deepEqual(f.seen.slice(-2),['setLocaltime','getUnixtime']);
  f.connectionLost=true;
  await assert.rejects(f.api.run('restart','root'),/Restart could not be confirmed/);
  assert.equal(f.seen.filter(m=>m==='reboot').length,1);
});
test('factory reset is offered only with LuCI-compatible storage and permissions',async()=>{
  const f=fixture();
  assert.equal((await f.api.permissions('root')).reset,false);
  f.mounts='overlayfs:/overlay / overlay rw';
  assert.equal((await f.api.permissions('root')).reset,true);
  f.mounts='';f.parts='mtd1: 00040000 00010000 "rootfs_data"';
  assert.equal((await f.api.permissions('root')).reset,true);
  f.deny='exec';
  assert.equal((await f.api.permissions('root')).reset,false);
  assert.equal((await f.api.permissions('user')).password,false);
  await assert.rejects(f.api.run('reset','root'));
});
