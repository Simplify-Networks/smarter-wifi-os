'use strict';
// Session-bound LuCI screens use the same navigation, dialogs and data status.
const SW = (() => {
  const $ = id => document.getElementById(id);
  const shell = document.querySelector('.shell');
  const view = $('maincontent').dataset.page;
  const h = text => String(text ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const icon = (name,size=19) => '<svg class="ico" width="'+size+'" height="'+size+'" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">'+(ICONS[name]||'')+'</svg>';
  function link(target,label,fragment='',description='') {
    const a=document.querySelector('[data-view="'+target+'"]');
    const accessible=description?' aria-label="'+h(description)+'"':'';
    return a ? '<a class="link row"'+accessible+' href="'+h(a.href+fragment)+'">'+h(label)+icon('chevron-right',16)+'</a>' : '';
  }
  const facts=rows=>'<dl class="readings">'+rows.map(([label,value])=>'<div><dt>'+h(label)+'</dt><dd>'+h(value)+'</dd></div>').join('')+'</dl>';
  const stat=(name,value)=>`<div><span class="eyebrow">${h(name)}</span><strong>${h(value===''?null:value)}</strong></div>`;
  function statusCard(glyph,tag,headline,note,summary,active=true){
    const indicator=active==='weak'?'weak':active?'':active===null?'idle':'offline';
    return `<div class="row ap-lead"><span class="ap-symbol">${icon(glyph,34)}</span>
      <div class="ap-heading"><div class="row eyebrow"><i class="dot ${indicator}"></i>${h(tag)}</div>
        <h2>${h(headline)}</h2><span class="network-caption">${h(note)}</span></div></div>
      <div class="ns-stats">${summary}</div>`;
  }
  const current=$('details');
  let toastTimer;
  function toast(text) {
    clearTimeout(toastTimer);
    $('toast').textContent=text;
    $('toast').classList.add('on');
    toastTimer=setTimeout(()=>$('toast').classList.remove('on'),3500);
  }
  function dialog(title,content,closable=true,descriptionId='') {
    if(descriptionId)current.setAttribute('aria-describedby',descriptionId);
    else current.removeAttribute('aria-describedby');
    current.innerHTML='<header class="spread"><h2 id="details-title">'+h(title)+'</h2>'+
      (closable?'<button type="button" class="iconbtn" aria-label="Close" data-dismiss>'+icon('x')+'</button>':'')+
      '</header>'+content;
    current.oncancel=closable?null:event=>event.preventDefault();
    if(!current.open) current.showModal();
    else current.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
    current.scrollTop=0;
    return current;
  }
  current.addEventListener('click',e=>{if(e.target.closest('[data-dismiss]'))current.close()});
  current.addEventListener('close',()=>{if(!current.open) current.replaceChildren()});

  // Use the same editor state for browser navigation and manual sign-out.
  let hasDraft=()=>false, inProgress=()=>false;
  function warnOnLeave(e){
    if(hasDraft()||inProgress()){e.preventDefault();e.returnValue=true}
  }
  function guardChanges(dirty,busy){
    hasDraft=dirty;
    inProgress=busy;
    window.addEventListener('beforeunload',warnOnLeave);
  }
  // Only an explicit action inside Your Smarter WiFi may open setup.
  const setupIntent='simplify.host.start';
  function beginSetup(){
    if(hasDraft()||inProgress())return toast('Finish your current changes first.');
    const wifi=document.querySelector('[data-view="wifi"]');
    try{sessionStorage.setItem(setupIntent,String(Date.now()))}
    catch{return toast('Allow session storage to open setup securely.')}
    location.assign(wifi.href);
  }
  function consumeSetupIntent(){
    try{
      const stamp=sessionStorage.getItem(setupIntent);
      sessionStorage.removeItem(setupIntent);
      const age=Date.now()-Number(stamp);
      return !!stamp&&age>=0&&age<30000;
    }catch{return false}
  }
  function endSession(){
    // A confirmed sign-out already covers discarding any page-local draft.
    window.removeEventListener('beforeunload',warnOnLeave);
    location.replace($('signout').dataset.logout);
  }
  $('signout').onclick=()=>{
    if(current.open)return;
    if(inProgress())return toast('Wait for the router to finish before signing out.');
    const note=hasDraft()?'Signing out will discard your unsaved changes.':'You’ll need to sign in again to manage this router.';
    dialog('Sign out?', '<p id="signout-note">'+note+'</p><footer>'+
      '<button type="button" id="signout-cancel" class="btn" autofocus data-dismiss>Cancel</button>'+
      '<button type="button" id="signout-confirm" class="btn primary">Sign out</button></footer>',true,'signout-note');
    $('signout-confirm').onclick=event=>{
      if(!current.open||event.currentTarget.disabled)return;
      event.currentTarget.disabled=true;
      endSession();
    };
  };
  function state(label='Live data',note='',status='') {
    $('state').innerHTML='<i class="dot '+status+'"></i>'+h(label);
    $('data-error').hidden=!note;
    $('data-error').textContent=note;
    $('updated').textContent=status==='offline'?'':'Updated '+new Date().toLocaleTimeString();
  }
  function revealCurrent(){
    const menu=document.querySelector('#nav nav'), active=menu?.querySelector('[aria-current="page"]');
    if(!active)return;
    const bounds=menu.getBoundingClientRect(),box=active.getBoundingClientRect();
    if(box.bottom>bounds.bottom || box.top<bounds.top)menu.scrollTop+=box.top-bounds.top-bounds.height/2;
  }
  const railKey='simplify.luci.compact';
  try { shell.classList.toggle('compact',localStorage.getItem(railKey)==='1'); } catch {}
  requestAnimationFrame(revealCurrent);
  function drawer(show) {
    if(show)requestAnimationFrame(revealCurrent);
    shell.classList.toggle('menushown',show);
    document.querySelector('.work').inert=show;
    const open=document.querySelector('.toolbar [data-act=menu]');
    open.setAttribute('aria-expanded',String(show));
    if(show)document.querySelector('#nav [data-act=menu]').focus();
  }
  document.querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>{
    if(b.dataset.act==='menu')drawer(!shell.classList.contains('menushown'));
    else {
      const compact=b.dataset.act==='collapse';
      shell.classList.toggle('compact',compact);
      try { localStorage.setItem(railKey,compact?'1':'0'); } catch {}
      document.querySelector(compact?'[data-act=expand]':'[data-act=collapse]').focus({preventScroll:true});
      requestAnimationFrame(revealCurrent);
    }
  });
  matchMedia('(max-width:850px)').addEventListener('change',()=>drawer(false));
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!document.querySelector('dialog[open]')&&shell.classList.contains('menushown')) {
      drawer(false);
      document.querySelector('.toolbar [data-act=menu]').focus();
    }
  });
  function start(read, interval=0) {
    let busy=false, timer;
    const refresh=async()=>{
      if(busy || (document.hidden&&view!=='wifi'))return;
      busy=true;
      $('refresh').disabled=true;
      $('refresh').classList.add('rotating');
      try { await read(); }
      catch {
        state('Disconnected','Unable to read the router. Check your connection and sign in again if the session expired.','offline');
        $(view).innerHTML='<div class="card empty"><h2>Router data unavailable</h2><button class="btn" id="again">Try again</button></div>';
        $('again').onclick=refresh;
        if(current.open)current.close();
      } finally {
        busy=false;
        $('refresh').disabled=false;
        $('refresh').classList.remove('rotating');
      }
    };
    function begin(){
      $('refresh').onclick=refresh;
      refresh();
      if(interval)timer=setInterval(refresh,interval);
    }
    window.addEventListener('pageshow',ev=>{if(ev.persisted)location.reload()});
    window.addEventListener('pagehide',()=>clearInterval(timer));
    if(interval)document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
    if(L.loaded)begin(); else document.addEventListener('luci-loaded',begin,{once:true});
    return refresh;
  }
  return {$,icon,h,link,facts,dialog,toast,state,start,stat,statusCard,guardChanges,endSession,beginSetup,consumeSetupIntent,closeDrawer:()=>{if(shell.classList.contains('menushown'))drawer(false)}};
})();
