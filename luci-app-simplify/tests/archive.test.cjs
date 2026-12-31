'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const path=require('node:path');
const source=require('node:fs').readFileSync(path.join(__dirname,'../files/www/luci-static/resources/simplify/archive.js'),'utf8');
const {inspect}=new Function('baseclass',source)({extend:value=>value});
const system='etc/config/system', services='etc/uci-defaults/10_disable_services';
const paths=['/'+system,'/etc/config/network','/'+services];
const compressed=data=>new Blob([gzipSync(data)]);
const archive=(...entries)=>compressed(Buffer.concat([...entries,Buffer.alloc(1024)]));
const octal=(value,width)=>value.toString(8).padStart(width,'0');
function entry(name=system,content='example',opts={}){
  const data=Buffer.from(content),header=Buffer.alloc(512);
  header.write(name);
  header.write(octal(opts.mode??0o644,7),100);
  header.write(opts.size??octal(data.length,11),124);
  header.fill(32,148,156);
  header.write(opts.type??'0',156);
  header.write(opts.link??'',157);
  header.write(opts.magic??'ustar  \0',257);
  header.write(opts.prefix??'',345);
  const checksum=header.reduce((sum,b)=>sum+b,0);
  header.write(octal(checksum,6)+'\0 ',148);
  return Buffer.concat([header,data,Buffer.alloc((512-data.length%512)%512)]);
}
test('accept sysupgrade headers and multiple blocks, returning only absolute paths',async()=>{
  const file=archive(entry(services,'/etc/init.d/example disable\n\nexit 0'),
    entry(system,'a'.repeat(512)),entry('etc/config/network','b'.repeat(719)));
  assert.deepEqual(await inspect(file,paths),['/'+services,'/'+system,'/etc/config/network']);
  assert.deepEqual(await inspect(archive(entry()),paths),['/'+system]);
  await assert.rejects(inspect(file,paths.slice(0,2)),/unsupported/);
});
test('refuse arbitrary instructions in the generated service list',async()=>{
  await assert.rejects(inspect(archive(entry(),entry(services,'extra action\nexit 0')),paths),/unsupported/);
});
test('require a current list and a nonempty system configuration',async()=>{
  await assert.rejects(inspect(archive(entry()),[]),/Refresh/);
  await assert.rejects(inspect(archive(entry('etc/config/network')),paths),/system settings/);
  await assert.rejects(inspect(archive(entry(system,'')),paths));
  await assert.rejects(inspect(archive(),paths));
  await assert.rejects(inspect(new Blob(),paths));
});
test('reject unexpected paths, duplicate files and ambiguous names',async()=>{
  await assert.rejects(inspect(archive(entry(),entry()),paths),/unsupported/);
  await assert.rejects(inspect(archive(entry(),entry('etc/config/unknown')),paths),/unsupported/);
  for(const name of ['../etc/passwd','etc/../passwd','etc/./file','etc//file','/etc/file','etc/file\0other','etc/file\n']){
    await assert.rejects(inspect(archive(entry(),entry(name)),paths.concat('/'+name)),/unsupported/);
  }
});
test('refuse links, paths with prefixes, special files, extended headers and invalid sizes',async()=>{
  for(const opts of [{type:'1'},{type:'2'},{type:'3'},{type:'5'},{type:'x'},{type:'L'},{type:'g'},
    {mode:0o4755},{prefix:'other'},{link:'elsewhere'},{size:'07garbage'},{size:'77777777777'},{magic:'wrong'}]){
    await assert.rejects(inspect(archive(entry(system,'example',opts)),paths));
  }
});
test('check tar checksum, file alignment padding, complete end blocks and gzip integrity',async()=>{
  const badChecksum=entry(),badPadding=entry();
  badChecksum[100]^=1;
  badPadding[1023]=1;
  const badGzip=gzipSync(Buffer.concat([entry(),Buffer.alloc(1024)]));
  badGzip[badGzip.length-8]^=1;
  for(const file of [archive(badChecksum),archive(badPadding),compressed(entry()),
    compressed(Buffer.concat([entry(),Buffer.alloc(512)])),archive(entry(),Buffer.alloc(1024),entry('etc/config/network')),
    new Blob([badGzip]),new Blob(['invalid private content'])]){
    await assert.rejects(inspect(file,paths),/intact OpenWrt backup/);
  }
});
test('stop oversized files at both compressed and expanded limits',async()=>{
  await assert.rejects(inspect(new Blob([Buffer.alloc(8*1024*1024+1)]),paths),/8 MiB/);
  await assert.rejects(inspect(compressed(Buffer.alloc(16*1024*1024+1)),paths),/16 MiB/);
});
