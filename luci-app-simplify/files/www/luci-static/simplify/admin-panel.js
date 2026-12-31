'use strict';
// Shared by the router and demo. Only the router adapter can issue LuCI requests.
const AdminPanel=(()=>{
  const tabs=[['general','General'],['account','Account'],['diagnostics','Diagnostics'],['maintenance','Maintenance']];
  const valid=tab=>tabs.some(([id])=>id===tab);
  function problem(old,next,confirm,initial=false){
    if(!initial&&!old)return ['current-password','Enter the current administrator password.'];
    if(!next.trim()||next.length<8||new TextEncoder().encode(next).length>128||/[\x00-\x1f\x7f]/.test(next))
      return ['new-password','Use at least 8 characters, up to 128 bytes, without control characters.'];
    if(next===old)return ['new-password','Choose a password different from the current one.'];
    if(next!==confirm)return ['confirm-password','The new passwords do not match.'];
    return null;
  }
  function mount(api){
    const {$,h,header,icon,link,account,initial,can,demo,toast}=api;
    const summary=$('net-summary'),form=$('system-form');
    const section=(id,body)=>'<section id="sys-'+id+'" class="system-panel" aria-label="'+id+'" hidden>'+body+'</section>';
    const disabled=ok=>ok?'':' disabled';
    const pass=(id,label)=>'<div class="ns-field"><label for="'+id+'">'+label+'</label>'+
      '<div class="admin-secret"><input type="password" id="'+id+'" required spellcheck="false" autocapitalize="none" autocomplete="'+
        (demo?'off':id==='current-password'?'current-password':'new-password')+'">'+
      '<button class="iconbtn" type="button" data-reveal="'+id+'" aria-label="Show '+label.toLowerCase()+'">'+icon('eye')+'</button></div></div>';
    const card=(symbol,title,body)=>'<section class="card network-card admin-card">'+header(symbol,title)+body+'</section>';
    const note=body=>'<p class="network-caption">'+body+'</p>';
    const action=(id,label,allowed,cls='')=>'<button type="button" class="btn '+cls+'" id="'+id+'"'+disabled(allowed)+'>'+label+'</button>';
    function route(key,symbol,title,description){
      const anchor=link(key,title);
      if(!anchor)return '';
      return '<div class="admin-route">'+icon(symbol,22)+'<div>'+anchor+note(description)+'</div></div>';
    }
    const accountBody='<div class="ns-grid">'+card('user','Administrator',
      '<div class="admin-identity"><span class="eyebrow">Username</span><strong>'+h(account||'Unavailable')+'</strong></div>'+
      note(demo?'Use made-up passwords only. This demo accepts any current password and never saves a replacement.':
        'LuCI manages the sign-in account. The OpenWrt root username is fixed. Changing its password also affects password-based SSH access.')+
      '<div class="ns-note">'+icon('wifi',18)+'<div>Your Wi-Fi password is separate. '+link('wifi','Wi-Fi settings')+'</div></div>')+
      '<form class="card network-card admin-card" id="admin-password" autocomplete="off" method="post" novalidate>'+
      header('key-round',initial?'Set admin password':'Change admin password')+
      (!can.password?note('Sign in with a permitted root account to change the administrator password.'):'')+
      '<fieldset class="admin-fields"'+disabled(can.password)+'>'+
      (initial?'':pass('current-password','Current password'))+pass('new-password','New password')+
      '<div class="admin-guidance"><span id="password-hint">Use at least 8 characters.</span><span id="password-quality" aria-live="polite"></span></div>'+
      pass('confirm-password','Confirm new password')+
      '<p id="password-error" role="alert" class="warning" hidden></p>'+
      '<div class="spread admin-buttons"><button type="reset" class="btn">Clear</button>'+
      '<button class="btn primary" type="submit" id="change-password">'+(initial?'Set password':'Change password')+'</button></div>'+
      '</fieldset></form></div>';
    const diagnostics=HostTools.markup()+'<div class="admin-shortcuts">'+
      route('diagnostics','activity','Run local checks','Check the router, wireless network, gateway and DNS.')+
      route('logs','logs','System log','Search, filter and copy recent events.')+'</div>';
    const tools=route('firmware','cpu','Firmware upgrade','Verify an image before installation.')+
      route('backup','archive','Backup','Download your router configuration.')+
      route('restore','history','Restore','Recover settings from a trusted backup.');
    const maintenance='<div class="ns-grid">'+card('hard-drive','Firmware & backups',
      (tools||note('Your account does not have firmware and backup access.'))+
      '<div class="ns-note">'+icon('info',16)+'Smarter WiFi OS 1.0.3-r16'+(demo?' · Demo':' · LuCI')+'</div>')+
      card('refresh-cw','Restart & reset',
        '<div class="admin-operation"><h3>Restart router</h3>'+note(can.restart?
          'Briefly disconnect all devices. Your settings will be kept.':'Your account does not have permission to restart the router.')+
          action('restart-router','Restart router',can.restart,'primary')+'</div>'+
        '<div class="admin-operation"><h3>Factory reset</h3>'+note(demo?'Restore the original demo. This clears your simulated changes.':
          can.reset?'Erase router settings and installed packages. Back up your settings before continuing in LuCI.':
          'Unavailable on this system. LuCI requires a resettable installation and reset permission.')+
          action('factory-reset',demo?'Reset demo':can.reset?'Continue to LuCI':'Factory reset',can.reset,'admin-caution')+'</div>')+'</div>';
    // Keep the original UCI form in place, including its draft and rollback hooks.
    const general=document.createElement('section');
    general.id='sys-general';general.className='system-panel';
    form.before(general);general.append(form);
    summary.insertAdjacentHTML('afterend',Segments.group('system-tab','System settings',tabs,'general'));
    general.insertAdjacentHTML('afterend',section('account',accountBody)+section('diagnostics',diagnostics)+section('maintenance',maintenance));
    general.querySelector('.ntp-title').parentElement.insertAdjacentHTML('beforeend',
      '<div class="admin-sync">'+icon('clock-3',18)+'<div><span>Device time</span><strong id="device-time"></strong></div>'+
      action('sync-device','Use device time',can.sync)+'</div>');
    const nav=$('system-tab'),pwd=$('admin-password'),error=$('password-error'),quality=$('password-quality');
    const clock=()=>{if($('device-time'))$('device-time').textContent=new Date().toLocaleTimeString('en-GB',{hourCycle:'h23'})};
    clock();
    function clear(){
      error.hidden=true;quality.textContent='';
      for(const input of pwd.querySelectorAll('input')){
        input.value='';input.type='password';input.removeAttribute('aria-invalid');
        const toggle=input.nextElementSibling;
        toggle.innerHTML=icon('eye');toggle.setAttribute('aria-label','Show '+input.labels[0].textContent.toLowerCase());
      }
    }
    function select(tab){
      const target=valid(tab)?tab:'general';
      if(target!=='account')clear();
      for(const [id] of tabs)$('sys-'+id).hidden=id!==target;
      Segments.set('system-tab',target);
      api.remember(target);
    }
    for(const button of nav.parentElement.querySelectorAll('button'))button.setAttribute('aria-controls','sys-'+button.value);
    nav.onchange=()=>select(nav.value);
    select(api.tab);
    HostTools.mount();
    pwd.addEventListener('click',e=>{
      const toggle=e.target.closest('[data-reveal]');
      if(!toggle)return;
      const input=$(toggle.dataset.reveal),reveal=input.type==='password';
      input.type=reveal?'text':'password';
      toggle.innerHTML=icon(reveal?'eye-off':'eye');
      toggle.setAttribute('aria-label',(reveal?'Hide ':'Show ')+input.labels[0].textContent.toLowerCase());
    });
    pwd.onreset=clear;
    pwd.oninput=()=>{
      error.hidden=true;
      for(const input of pwd.querySelectorAll('[aria-invalid]'))input.removeAttribute('aria-invalid');
      const n=$('new-password').value;
      quality.textContent=!n?'':n.length<8?'Too short':n.length<14?'Valid length':'Long passphrase';
    };
    function issue(id,message){
      error.textContent=message;error.hidden=false;
      const field=$(id);field.setAttribute('aria-invalid','true');field.focus();
    }
    function ready(){
      if(api.busy())return false;
      if(api.dirty()){
        toast('Save or discard your General changes first.');
        select('general');nav.parentElement.querySelector('[value=general]').focus();return false;
      }
      return true;
    }
    pwd.onsubmit=e=>{
      e.preventDefault();
      if(!can.password||!ready())return;
      const invalid=problem($('current-password')?.value||'',$('new-password').value,$('confirm-password').value,initial);
      if(invalid){issue(...invalid);return}
      api.confirm('Change admin password?',demo?'This simulates a password change. Your demo sign-in will stay the same.':
        'Your Wi-Fi password will stay the same. After the change, sign back in with the new administrator password.',
        'Change password',async()=>{
          const old=$('current-password')?.value||'',next=$('new-password').value;
          if(problem(old,next,$('confirm-password').value,initial))return;
          clear();
          await api.password(old,next);
        });
    };
    $('sync-device').onclick=()=>{
      if(!can.sync||!ready())return;
      api.confirm('Use device time?', 'Set the router clock to the time on this device. Automatic time sync can adjust it again. Your time zone stays the same.','Sync now',api.sync);
    };
    $('restart-router').onclick=()=>{
      if(!can.restart||!ready())return;
      api.confirm('Restart router?',(demo?'The demo will simulate a brief interruption. ':'Wi-Fi, internet and this page will disconnect while the router restarts. ')+
        'Your settings will be kept.','Restart router',api.restart);
    };
    $('factory-reset').onclick=()=>{
      if(!can.reset||!ready())return;
      api.confirm(demo?'Reset demo settings?':'Open factory reset in LuCI?',demo?
        'This clears your custom settings and restores the original demo. You cannot undo this action.':
        'Download a backup first. In LuCI, use Reset to defaults only if you intend to erase this router’s settings.',
        demo?'Reset demo':'Continue to LuCI',api.reset,true);
    };
    return {clock,clear,select};
  }
  return {mount,problem,valid};
})();
