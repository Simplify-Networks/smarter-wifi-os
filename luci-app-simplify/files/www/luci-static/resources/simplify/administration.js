'use strict';
'require baseclass';
'require rpc';
'require fs';

// Use only existing LuCI permissions. No shell or new ACL grants.
const call=(object,method,params=[])=>rpc.declare({object,method,params,nobatch:true,reject:true});
const access=call('session','access',['scope','object','function']);
const changes=call('uci','changes');
const authenticate=call('session','login',['username','password','timeout']);
const changePassword=call('luci','setPassword',['username','password']);
const setTime=call('luci','setLocaltime',['localtime']);
const getTime=call('luci','getUnixtime');
const reboot=call('system','reboot');
const denied='This action needs an authorised LuCI session over HTTPS. Sign in again and check permissions.';
class Notice extends Error {}
function requireTrue(ok,text=denied){if(!ok)throw new Notice(text)}
function session(){
  const id=rpc.getSessionID();
  requireTrue(location.protocol==='https:'&&typeof id==='string'&&/^[a-f0-9]{32}$/i.test(id)&&!/^0+$/.test(id));
  return id;
}
async function allowed(...args){try{return (await access(...args))?.access===true}catch{return false}}
async function resetSupported(){
  if(!await allowed('file','/sbin/firstboot -r -y','exec'))return false;
  // Match the rootfs_data check in LuCI's system/flash view.
  const [parts,mounts]=await Promise.all(['/proc/mtd','/proc/mounts'].map(p=>fs.read(p).catch(()=>'')));
  return /"rootfs_data"/.test(parts)||/overlayfs:\/overlay \/ /.test(mounts);
}
async function permissions(name){
  const id=session();
  const [password,sync,restart,reset]=await Promise.all([
    name==='root'&&allowed('ubus','luci','setPassword'),allowed('ubus','luci','setLocaltime'),
    allowed('ubus','system','reboot'),resetSupported()
  ]);
  requireTrue(id===session());
  return {password,sync,restart,reset};
}
async function run(action,name,old,next,initial=false){
  try{
    const id=session();
    requireTrue(['sync','restart','password'].includes(action));
    const capability=action==='restart'?['system','reboot']:['luci',action==='sync'?'setLocaltime':'setPassword'];
    requireTrue(await allowed('ubus',...capability));
    const pending=(await changes())?.changes;
    requireTrue(pending&&typeof pending==='object'&&!Array.isArray(pending)&&
      Object.values(pending).every(list=>Array.isArray(list)&&!list.length),
      'Review or discard pending LuCI changes first.');
    requireTrue(session()===id);
    if(action==='password'){
      requireTrue(name==='root'&&typeof next==='string'&&typeof old==='string'&&next!==old&&
        next.length>=8&&next.trim()&&new TextEncoder().encode(next).length<=128&&!/[\x00-\x1f\x7f]/.test(next),
        'Check the new password and try again.');
      if(!initial){
        // Ask the existing rpcd authentication service to recheck the current password.
        // Never replace the active LuCI session or retain the short-lived response.
        const valid=old&&(await authenticate('root',old,5).catch(()=>null))?.data?.username==='root';
        requireTrue(valid,'Could not verify the current password. Check the password and your LuCI session.');
      }
      requireTrue(id===session());
      const saved=await changePassword('root',next).catch(()=>null);
      requireTrue(saved?.result===true,'Password change could not be confirmed. Check access before retrying.');
    }else if(action==='sync'){
      const seconds=Math.floor(Date.now()/1000);
      requireTrue((await setTime(seconds))?.result===seconds&&id===session(),'The clock update could not be confirmed.');
      const now=(await getTime())?.result;
      requireTrue(Number.isFinite(now)&&Math.abs(now-Date.now()/1000)<8,'The router clock still differs. Check automatic time sync.');
    }else{
      const result=await reboot().catch(()=>null);
      requireTrue(result===0||result?.result===0||(result&&typeof result==='object'&&!Object.keys(result).length),
        'Restart could not be confirmed. Wait for the router to reconnect before trying again.');
    }
  }catch(e){
    throw new Error(e instanceof Notice?e.message:'The router did not confirm the action. Check your connection and sign-in.');
  }
}
return baseclass.extend({permissions,run});
