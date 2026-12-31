'use strict';
(()=>{
  const {$,icon,h,dialog,link,toast,state,start}=SW;
  const {stat,statusCard,header,info,adminLink,check,field}=NetSettings;
  const page=$('maincontent').dataset.page,root=$(page);
  const image=page==='firmware',backup=page==='backup';
  const kind=image?'image':backup?'backup':'archive';
  const title=image?'Firmware upgrade':backup?'Backup':'Restore';
  const panel=$('details');
  let api,archive,data,file,busy=false;
  const bytes=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?(n/1024).toFixed(1)+' KiB':n+' bytes';
  const heading=()=>'<header class="hero spread"><h1>'+title+'</h1>'+adminLink('Advanced maintenance','Advanced maintenance')+'</header>';
  const step=(glyph,name,note)=>'<div class="row prep-step"><span>'+icon(glyph,20)+'</span><div><strong>'+h(name)+'</strong><p class="network-caption">'+h(note)+'</p></div></div>';
  const action=(id,label,glyph,disabled=false)=>'<button id="'+id+'" class="btn primary" '+(disabled?'disabled':'')+'>'+icon(glyph,18)+label+'</button>';
  function summary(){
    const {device:d,runtime:r,paths}=data;
    const v=d.release;
    return '<section class="card ap-card" id="net-summary">'+statusCard(image?'cpu':'router',
      image?'Installed firmware':'Current router',image?v.distribution+' '+v.version:d.hostname,d.model||d.board_name,
      (image?stat('Revision',v.revision):stat('OpenWrt',v.version))+stat('Target',v.target)+
      (image?stat('Free in /tmp',r.tmp?.free!=null?bytes(r.tmp.free*1024):'—'):stat('Backup files',paths.length?String(paths.length):'—')))+'</section>';
  }
  function preparation(){
    return '<section class="card network-card prep">'+(image?
      header('shield-check','Before upgrading')+
      step('archive','Save a backup','An upgrade can replace installed packages, including this interface.')+
      step('file-check-2','Match the image','Use a trusted image for your exact device. Have the publisher’s SHA-256 checksum ready.')+
      step('refresh-cw','Plan for a restart','Use a wired connection and keep the router powered throughout the upgrade.'):
      backup?header('lock-keyhole','Keep your backup safe')+
      step('key-round','Protect your credentials','The archive contains passwords and private keys. Store it in an encrypted location.')+
      step('history','Restore to this router','Use a compatible OpenWrt release. Custom files may need separate review.')+
      step('package','Save packages separately','A configuration backup excludes firmware and installed applications.'):
      header('shield-check','Before restoring')+
      step('file-archive','Use a trusted backup','Only restore a backup you created on this router. A valid archive can still contain unsafe settings.')+
      step('router','Check your access','Restoring can change the router address, passwords and Wi-Fi networks.')+
      step('history','Save the current settings','The router will restart. You cannot undo a restore automatically.'))+
      '<div class="ns-footlink">'+(backup?link('restore','Restore a backup'):link('backup','Back up now'))+'</div></section>';
  }
  function picker(){
    const label=image?'Choose firmware':'Choose backup';
    return '<section class="card network-card file-card">'+
      header(image?'cpu':'history',image?'Firmware image':'Backup archive')+
      '<p class="network-caption">'+(image?'Choose a sysupgrade image. OpenWrt will test compatibility before you can install it.':
        'Choose an OpenWrt .tar.gz backup up to 8 MiB. You can review the files before sending them to the router.')+'</p>'+
      '<label class="drop-zone" id="drop-zone"><input type="file" id="upload" aria-label="'+label+'" accept="'+
        (image?'.bin,.itb,.img,.gz,.tar,.trx,.fit':'.gz,.tgz,application/gzip')+'" '+(!data.enabled?'disabled':'')+'>'+
        '<span class="upload-icon">'+icon('cloud-upload',30)+'</span><strong id="file-name">'+label+'</strong>'+
        '<span class="network-caption" id="file-detail">Drag a file here or browse</span></label>'+
      '<div class="file-actions spread"><button class="link" id="clear-file" hidden>Remove file</button>'+
      action('check-file',image?'Check image':'Review backup',image?'file-check-2':'arrow-right',true)+'</div></section>';
  }
  function exporter(){
    return '<section class="card network-card export">'+header('archive','Configuration backup')+
      '<p class="network-caption">Save the router’s current configuration as an OpenWrt archive. Changes waiting in LuCI are excluded.</p>'+
      '<div class="archive-cover"><span class="upload-icon">'+icon('file-archive',34)+'</span><strong>OpenWrt backup</strong>'+
      '<span class="network-caption">'+data.paths.length+' files · .tar.gz · Unencrypted</span></div>'+
      '<div class="file-actions">'+action('download-backup','Download backup','download',!data.enabled)+'</div></section>';
  }
  function fileList(){
    return '<section class="card file-inventory"><header class="spread">'+header('folder','Included files')+
      '<span class="pill" id="found" role="status"></span></header>'+
      '<label class="find">'+icon('search',18)+'<input type="search" id="find-file" placeholder="Search file paths" aria-label="Search file paths"></label>'+
      '<div class="path-list" tabindex="0" id="file-list"></div></section>';
  }
  const pathList=paths=>paths.map(path=>'<div>'+icon('file-check-2',16)+'<span>'+h(path)+'</span></div>').join('');
  function list(){
    const term=$('find-file').value.trim().toLowerCase();
    const found=data.paths.filter(path=>path.toLowerCase().includes(term));
    $('file-list').innerHTML=pathList(found)||'<p class="network-caption">No matching files</p>';
    $('found').textContent=found.length+' of '+data.paths.length;
    $('file-list').scrollTop=0;
  }
  function select(next){
    if(!data.enabled||busy)return;
    file=next||null;
    $('upload').value='';
    $('file-name').textContent=file?file.name:image?'Choose firmware':'Choose backup';
    $('file-detail').textContent=file?bytes(file.size)+' · Choose another file':'Drag a file here or browse';
    $('drop-zone').classList.toggle('selected',!!file);
    $('clear-file').hidden=!file;
    $('check-file').disabled=!file;
    $('file-error').hidden=true;
  }
  function render(){
    file=null;
    root.innerHTML=heading()+summary()+(data.enabled?'':info('Read-only access. A router administrator with maintenance permissions is required.'))+
      '<div class="ns-grid">'+(backup?exporter():picker())+preparation()+'</div>'+
      '<p class="warning" id="file-error" role="alert" tabindex="-1" hidden></p>'+
      (backup?fileList():'')+'<div class="spread ns-related">'+link('system','System settings')+
      (image?link('restore','Restore a backup'):link('firmware','Firmware upgrade'))+'</div>';
    if(backup){
      $('find-file').oninput=list;
      list();
      $('download-backup').onclick=save;
    }else{
      const zone=$('drop-zone');
      zone.ondragover=e=>{e.preventDefault();if(data.enabled)zone.classList.add('over')};
      zone.ondragleave=()=>zone.classList.remove('over');
      zone.ondrop=e=>{
        e.preventDefault();zone.classList.remove('over');
        if(e.dataTransfer.files.length===1)select(e.dataTransfer.files[0]);else error('Choose one file at a time.');
      };
      $('upload').onchange=e=>{if(e.target.files.length)select(e.target.files[0])};
      $('clear-file').onclick=()=>select(null);
      $('check-file').onclick=review;
    }
    state(data.enabled?'Live data':'Read only');
  }
  function error(message){
    if(panel.open)panel.close();
    const el=$('file-error');el.textContent=message;el.hidden=false;el.focus();
  }
  function progress(message){
    if(!panel.open||!$('operation'))dialog('Please wait','<p id="operation" role="status"></p><progress class="operation-progress" aria-label="Maintenance in progress"></progress>',false);
    $('operation').textContent=message;
  }
  async function save(){
    if(busy)return;
    busy=true;
    progress('Creating the backup on your router…');
    try{
      const blob=await api.download();
      const url=URL.createObjectURL(blob);
      const a=document.createElement('a');
      a.download='backup-'+data.device.hostname.replace(/[^A-Za-z0-9.-]/g,'-')+'-'+new Date().toISOString().slice(0,10)+'.tar.gz';
      a.href=url;document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      $('file-error').hidden=true;
      panel.close();
      toast('Backup download started · '+bytes(blob.size));
    }catch(e){error(api.hint(e))}finally{busy=false}
  }
  async function review(){
    if(!file||busy)return;
    busy=true;
    $('file-error').hidden=true;
    progress('Reading the selected file…');
    try{
      const size=file.size;
      if(size<1||size>(image?data.runtime.tmp.free*1024:8388608)){
        error(image?'Select a nonempty image that fits in temporary storage.':'Choose a nonempty backup of 8 MiB or less.');return;
      }
      let files;
      if(!image){
        try{files=await archive.inspect(file,data.paths)}
        catch(e){error(e.message);return}
      }
      const digest=await api.digest(file);
      const result=image?await api.transfer(kind,file,digest,{action:'check'},progress):null;
      if(image&&!result.keep&&!data.reset){error('This firmware requires resetting the router. Check your permissions.');return}
      const controls=image?
        field('checksum','Publisher’s SHA-256 checksum','','Paste the 64-character checksum','maxlength="72"')+
        '<p class="network-caption" role="status" id="match">Compare with the checksum published for this exact file.</p>'+
        (result.keep&&data.reset?check('keep-settings','Keep router settings',true):info(result.keep?'Router settings will be retained.':'This image requires a reset.'))+
        '<p class="network-caption" id="upgrade-effect"></p>':
        '<details class="restore-paths"><summary>Review '+files.length+' files</summary><div class="path-list" tabindex="0">'+pathList(files)+'</div></details>'+
        '<p>Restoring overwrites matching files and restarts the router. You may need the previous address and password to reconnect.</p>';
      dialog(image?'Review firmware upgrade':'Review restore',
        '<div class="review-file"><div class="row checked-file">'+icon('circle-check',20)+(image?'OpenWrt compatibility test passed':'Archive structure checked')+'</div>'+
        '<div class="ns-well"><strong>'+h(file.name)+'</strong><span>'+bytes(size)+' · SHA-256</span><code>'+digest+'</code></div>'+
        controls+'<label class="row acknowledgement"><input type="checkbox" id="acknowledge">'+
        (image?'I have a backup and can keep the router powered during the upgrade.':'I trust this backup and understand that it will replace my current settings.')+'</label></div>'+
        '<footer><button class="btn" data-dismiss>Back</button><button class="btn danger" id="start-maintenance" disabled>'+
        (image?'Install and restart':'Restore and restart')+'</button></footer>');
      const keep=()=>image&&($('keep-settings')?.checked??result.keep);
      function update(){
        let matched=true;
        if(image){
          const given=$('checksum').value.trim().toLowerCase();
          matched=given===digest;
          $('match').textContent=given?(matched?'Checksums match.':'Checksums do not match. Check the image and its source.'):'Paste the checksum published for this exact file.';
          $('match').classList.toggle('warning',!!given&&!matched);
          $('upgrade-effect').textContent=keep()?'OpenWrt will try to retain your configuration. You may need to reinstall apps after the restart.':
            'The upgrade will erase your settings and passwords. Reconnect at the new firmware’s default address.';
          $('upgrade-effect').classList.toggle('warning',!keep());
        }
        $('start-maintenance').disabled=!matched||!$('acknowledge').checked;
      }
      if(image)$('checksum').oninput=update;
      if($('keep-settings'))$('keep-settings').onchange=()=>{$('acknowledge').checked=false;update()};
      $('acknowledge').onchange=update;
      $('start-maintenance').onclick=()=>install(digest,image?{action:'upgrade',keep:keep()}:{action:'restore',paths:files});
      update();
    }catch(e){error(api.hint(e))}finally{busy=false}
  }
  async function install(digest,options){
    if(busy||$('start-maintenance').disabled)return;
    busy=true;
    progress('Verifying the file and permissions…');
    try{
      await api.transfer(kind,file,digest,options,progress);
      file=null;
      dialog(image?'Upgrade requested':'Restart requested',
        '<p>Keep the router powered. Wait for the restart to finish. If the address changed, reconnect using the new address.</p>'+
        '<footer><a class="btn primary" href="'+h(L.url('admin'))+'">Reconnect</a></footer>',false);
    }catch(e){error(api.hint(e))}finally{busy=false}
  }
  function read(){
    if(location.protocol!=='https:'){
      state('HTTPS required','Open the router’s HTTPS address to manage backups and firmware.','weak');
      root.replaceChildren();return;
    }
    if(busy||panel.open)return;
    if(file){
      dialog('Discard the selected file?','<p>Refreshing clears your selection.</p><footer><button class="btn" data-dismiss>Cancel</button><button id="clear-selection" class="btn primary">Discard</button></footer>');
      $('clear-selection').onclick=()=>{file=null;panel.close();refresh()};
      return;
    }
    return load();
  }
  async function load(){
    root.innerHTML=heading()+'<section class="card loading">Reading your router…</section>';
    try{
      api=await L.require('simplify.maintenance');
      if(kind==='archive')archive=await L.require('simplify.archive');
      data=await api.read(kind);
      render();
    }catch(e){
      state('Unavailable',api?.hint(e)||'Check your connection and LuCI account.','weak');
      root.innerHTML=heading()+'<section class="card empty"><h2>Maintenance unavailable</h2><button id="again" class="btn">Try again</button></section>';
      $('again').onclick=refresh;
    }
  }
  SW.guardChanges(()=>false,()=>busy);
  const refresh=start(read);
})();
