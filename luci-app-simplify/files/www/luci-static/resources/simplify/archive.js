'use strict';
'require baseclass';

// Check the small, regular-file tar archives produced by sysupgrade on this
// router. This is a preflight for trusted backups, not proof of their origin.
const compressedLimit=8*1024*1024, expandedLimit=16*1024*1024;
const block=512;
const empty=bytes=>bytes.every(b=>b===0);
const ascii=bytes=>String.fromCharCode(...bytes);
const invalid='Choose an intact OpenWrt backup from this router.';
const custom='This archive uses an unsupported format or file path. Review custom backups in advanced LuCI.';
function requireValid(ok,reason=invalid){
  if(!ok)throw new Error(reason);
}
async function unpack(file){
  requireValid(file?.size>0);
  requireValid(file.size<=compressedLimit,'Choose a backup of 8 MiB or less.');
  requireValid(typeof DecompressionStream==='function'&&typeof file.stream==='function',
    'Use a current browser to check the archive or review it in advanced LuCI.');
  // Enforce the expanded limit as we read, even when the gzip size is wrong.
  const data=new Uint8Array(expandedLimit);
  let size=0;
  try {
    const reader=file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(value.length>expandedLimit-size){
        await reader.cancel();
        return null;
      }
      data.set(value,size);
      size+=value.length;
    }
  } catch {
    throw new Error(invalid);
  }
  return data.subarray(0,size);
}

function octal(bytes){
  const text=ascii(bytes);
  requireValid(/^[0-7]+\0 ?$/.test(text));
  return parseInt(text,8);
}
function parseHeader(header){
  let checksum=0;
  for(let i=0;i<block;i++)checksum+=i>=148&&i<156?32:header[i];
  requireValid(checksum===octal(header.subarray(148,156)));
  const magic=ascii(header.subarray(257,265));
  requireValid(magic==='ustar  \0'||magic==='ustar\x0000',custom);
  // Exclude links, extended headers, name prefixes and special permission bits.
  requireValid(header[156]===48&&empty(header.subarray(157,257))&&
    empty(header.subarray(345))&&octal(header.subarray(100,108))<=0o777,custom);
  const path=ascii(header.subarray(0,100)).replace(/\0+$/,'');
  requireValid(path.split('/').every(part=>/^[a-zA-Z0-9._+-]+$/.test(part)&&part!=='.'&&part!=='..'),custom);
  return {path:'/'+path,size:octal(header.subarray(124,136))};
}

async function inspect(file,paths){
  requireValid(Array.isArray(paths)&&paths.length,'Refresh the router’s list of backup files first.');
  const allowed=new Set(paths), seen=new Set();
  const data=await unpack(file);
  requireValid(data,'Choose a backup that expands to 16 MiB or less.');
  requireValid(data.length%block===0);
  let pos=0;
  while(pos+block<=data.length){
    const header=data.subarray(pos,pos+block);
    if(empty(header))break;
    const {path,size}=parseHeader(header);
    requireValid(allowed.has(path)&&!seen.has(path),custom);
    seen.add(path);
    pos+=block;
    const next=pos+Math.ceil(size/block)*block;
    requireValid(next<=data.length&&empty(data.subarray(pos+size,next)));
    if(path==='/etc/config/system')requireValid(size>0);
    // sysupgrade adds this generated script outside its --list-backup output.
    // If explicitly allowed, accept only its standard service-disable commands.
    if(path==='/etc/uci-defaults/10_disable_services'){
      requireValid(size<=32768&&/^(?:\/etc\/init\.d\/[A-Za-z0-9._+-]+ disable\n)*\nexit 0\n?$/.test(ascii(data.subarray(pos,pos+size))),custom);
    }
    pos=next;
  }
  requireValid(pos+2*block<=data.length&&empty(data.subarray(pos)));
  requireValid(seen.has('/etc/config/system'),'Choose an OpenWrt backup containing the system settings.');
  return [...seen];
}
return baseclass.extend({inspect});
