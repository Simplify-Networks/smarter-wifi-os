'use strict';
'require baseclass';
'require rpc';
'require fs';

// Only LuCI's two fixed upload paths and stock flash commands are used.
// No browser-provided path or filename is passed to rpcd.
const method=(object,method,params=[])=>rpc.declare({object,method,params,reject:true,nobatch:true});
const board=method('system','board'),info=method('system','info'),changes=method('uci','changes');
const validate=method('system','validate_firmware_image',['path']);
const access=method('session','access',['scope','object','function']);
const file={image:'/tmp/firmware.bin',archive:'/tmp/backup.tar.gz'};
const report='/usr/libexec/smarterwifi-stage',upgrade='/sbin/sysupgrade';
const sha=/^[0-9a-f]{64}$/;
const generated='/etc/uci-defaults/10_disable_services';
const networkError='The router did not respond. Check your connection and LuCI permissions.';
const permissions='Sign in with an account that has maintenance permissions.';
class Notice extends Error {}
function ensure(ok,message=networkError){if(!ok)throw new Notice(message);}
async function allowed(...args){try{return (await access(...args))?.access===true}catch{return false}}
function session(){
  const sid=rpc.getSessionID();
  ensure(typeof sid==='string'&&/^[a-f0-9]{32}$/i.test(sid)&&!/^0+$/.test(sid),permissions);
  ensure(location.protocol==='https:',permissions);
  return sid;
}
const exec=cmd=>allowed('file',cmd,'exec');
async function grants(kind){
  if(kind==='backup')return exec(upgrade+' --list-backup');
  const path=file[kind];
  const checks=[allowed('ubus','file','remove'),allowed('file',path,'write'),
    exec(report+' '+kind),allowed('ubus','uci','changes')];
  if(kind==='image')checks.push(allowed('ubus','system','validate_firmware_image'),
    exec(upgrade+' --test '+path),exec(upgrade+' '+path));
  else checks.push(exec(upgrade+' --list-backup'),exec('/bin/tar -tzf '+path),exec(upgrade+' --restore-backup '+path),exec('/sbin/reboot'));
  return (await Promise.all(checks)).every(Boolean);
}
const lines=str=>String(str||'').split('\n').filter(Boolean);
async function paths(){
  const res=await fs.exec(upgrade,['--list-backup']);
  ensure(res.code===0&&res.stdout,'Could not list the router’s backup files.');
  return [...new Set([...lines(res.stdout),generated])].sort();
}
async function read(kind){
  session();
  const [device,runtime,enabled]=await Promise.all([board(),info(),grants(kind)]);
  ensure(device?.release?.version&&runtime?.memory?.total);
  if(kind==='backup')ensure(enabled,permissions);
  return {device,runtime,enabled,paths:kind==='image'||!enabled?[]:await paths(),
    reset:kind==='image'&&enabled&&await exec(upgrade+' -n '+file.image)};
}
async function digest(blob){
  ensure(globalThis.crypto?.subtle,'Use an up-to-date browser over HTTPS to check the file.');
  const bytes=new Uint8Array(await blob.arrayBuffer());
  try{
    const sum=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(sum),b=>b.toString(16).padStart(2,'0')).join('');
  }finally{bytes.fill(0)}
}
async function ready(kind,blob){
  ensure(location.protocol==='https:',permissions);
  ensure(await grants(kind),permissions);
  const [pending,system]=await Promise.all([changes(),info()]);
  const edits=pending?.changes;
  ensure(edits&&typeof edits==='object'&&Object.values(edits).every(v=>Array.isArray(v)&&v.length===0),
    'Finish or discard pending LuCI changes before continuing.');
  if(!blob)return;
  const room=Math.min(system.tmp?.free*1024,system.memory?.available??system.memory?.free);
  ensure(Number.isFinite(room)&&blob.size>0&&blob.size+4194304<=room,'Check the file size and available temporary space on the router.');
}
function send(endpoint,body){
  const url=new URL(L.env.cgi_base+'/cgi-'+endpoint,location.href);
  ensure(url.origin===location.origin&&url.protocol==='https:');
  return fetch(url,{method:'POST',body,mode:'same-origin',cache:'no-store',redirect:'error',credentials:'same-origin'});
}
async function download(){
  const response=await send('backup',new URLSearchParams({sessionid:session()}));
  ensure(response.ok,'The router could not create a backup. Check your LuCI permissions.');
  const blob=await response.blob(), magic=new Uint8Array(await blob.slice(0,2).arrayBuffer());
  ensure(magic[0]===31&&magic[1]===139,'The router did not return a gzip archive. Check your session.');
  return blob;
}
async function staged(kind){
  const res=await fs.exec(report,[kind]);
  ensure(res.code===0,'Could not check the router’s upload area. Check maintenance permissions.');
  const result=res.stdout?.trim().split(/\s/)[0];
  ensure(result==='empty'||sha.test(result));
  return result;
}
async function validateImage(){
  const result=await validate(file.image);
  ensure(result?.valid===true,'OpenWrt rejected this image. Check the model, target and file type.');
  const test=await fs.exec(upgrade,['--test',file.image]);
  ensure(test.code===0,'The OpenWrt compatibility test failed. Choose a different image.');
  return result.allow_backup===true;
}
async function validateRestore(list){
  const res=await fs.exec('/bin/tar',['-tzf',file.archive]);
  const remote=lines(res.stdout).map(name=>'/'+name);
  const permitted=new Set(await paths());
  ensure(res.code===0&&Array.isArray(list)&&list.includes('/etc/config/system')&&
    remote.length===list.length&&list.every((name,i)=>remote[i]===name&&permitted.has(name)),
    'The router’s file list changed or the backup could not be verified. Review the archive again.');
}
let busy=false;
async function transfer(kind,blob,expected,options,progress){
  ensure(!busy,'Wait for maintenance to finish.');
  ensure(sha.test(expected)&&['image','archive'].includes(kind)&&blob?.size>0);
  const image=kind==='image', action=options.action;
  ensure(image?['check','upgrade'].includes(action):action==='restore');
  const sid=session(),path=file[kind];
  let sent=false,started=false;
  busy=true;
  try{
    await ready(kind,blob);
    if(action==='upgrade'&&!options.keep)ensure(await exec(upgrade+' -n '+path),permissions);
    ensure(await staged(kind)==='empty','Another upload is already on the router. Finish that operation or ask the administrator to clear the temporary file.');
    progress(image?'Sending image to the router…':'Sending the archive to the router…');
    const body=new FormData();
    body.append('sessionid',sid);
    body.append('filename',path);
    body.append('filedata',blob,image?'firmware.bin':'backup.tar.gz');
    sent=true;
    const response=await send('upload',body);
    ensure(response.ok,'Upload failed. Check your session and available space.');
    const reply=await response.json();
    ensure(!reply.failure&&Number(reply.size)===blob.size&&reply.sha256sum===expected,
      'Upload verification failed. Check the file and temporary space on the router.');
    progress(image?'Checking compatibility with OpenWrt…':'Checking the archive on the router…');
    const keep=image?await validateImage():await validateRestore(options.paths);
    if(action==='check')return {keep};
    if(image)ensure(typeof options.keep==='boolean'&&(!options.keep||keep),'This image cannot retain settings. Review the image again.');
    await ready(kind);
    ensure(await staged(kind)===expected&&rpc.getSessionID()===sid,'The staged file or session changed. Start again.');
    progress(image?'Starting the firmware upgrade…':'Restoring configuration files…');
    const args=image?(options.keep?[path]:['-n',path]):['--restore-backup',path];
    started=true; // Never delete firmware or retry after a lost acknowledgement.
    const res=await fs.exec(upgrade,args);
    if(res.code!==0){
      started=false;
      throw new Notice(image?'OpenWrt could not start the upgrade. Check the system log.':
        'Restore failed. Some files may have changed. Check the router before rebooting.');
    }
    if(!image){
      progress('Settings restored. Restarting the router…');
      try{
        if(await staged(kind)===expected)await fs.remove(path);
        const reboot=await fs.exec('/sbin/reboot',[]);
        ensure(reboot.code===0);
      }catch{
        throw new Notice('Settings were written. The restart was not confirmed. Check the router before restarting it manually.');
      }
    }
    return {started:true};
  }catch(e){
    if(e instanceof Notice)throw e;
    throw new Notice(started?'The router disconnected after the request. Wait for it to restart and check its status before trying again.':networkError);
  }finally{
    try{
      if(sent&&!started){
        const current=await staged(kind);
        if(current===expected)await fs.remove(path);
        else ensure(current==='empty','A different upload is in the temporary location. Ask the administrator to check it before retrying.');
      }
    }catch{
      throw new Notice('Check the temporary upload at '+path+' with the administrator before retrying.');
    }finally{busy=false}
  }
}
return baseclass.extend({
  read,digest,download,transfer,
  hint:e=>e instanceof Notice?e.message:networkError
});
