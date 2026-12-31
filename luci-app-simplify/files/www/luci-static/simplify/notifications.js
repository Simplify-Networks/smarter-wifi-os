'use strict';
(()=>{
  const {$,h,icon,state,start,link,toast}=SW;
  const {statusCard,stat}=NetSettings;
  const root=$('notifications');
  const interval=Math.max(5,Number(L.env.pollinterval)||5)*1000;
  const categories={'Network':'globe','Wi-Fi':'wifi','System':'router'};
  const names={dashboard:'Dashboard',diagnostics:'Diagnostics',system:'System settings',
    internet:'Internet settings',traffic:'Traffic monitor',devices:'Connected devices',wifi:'Wi-Fi settings'};
  let adapter,inbox;
  function setup(){
    root.innerHTML='<header class="hero spread"><h1>Notifications</h1>'+link('logs','System log')+'</header>'+
      '<section id="net-summary" class="card ap-card"></section>'+
      '<section class="card notify-panel"><div class="spread notify-actions"><div class="row">'+
      Segments.group('notify-filter','Notification status',[['','All updates'],['unread','Unread'],['alert','Alerts'],['read','Read']],'')+
      Segments.group('notify-category','Category',[['','All categories'],['Network','Network'],['Wi-Fi','Wi-Fi'],['System','System']],'')+'</div>'+
      '<button class="btn" id="notify-all">'+icon('check',17)+'Mark all as read</button></div>'+
      '<div id="notify-list"></div></section>'+
      '<p class="network-caption rate-note">Includes current conditions and changes detected while this page is open. The most recent 80 updates and their read status are kept until you leave.</p>';
    $('notify-filter').onchange=$('notify-category').onchange=draw;
    $('notify-all').onclick=()=>{inbox.mark();draw();toast('All notifications marked as read')};
    $('notify-list').onclick=e=>{
      const button=e.target.closest('button[data-read]');
      if(!button)return;
      const id=Number(button.dataset.read);
      const entry=inbox.list().find(v=>v.id===id);
      if(!entry)return;
      inbox.mark(id,!entry.read);draw();
      const next=$('notify-list').querySelector('[data-read="'+id+'"]')||$('notify-filter').parentElement.querySelector('[aria-pressed=true]');
      next.focus({preventScroll:true});
    };
  }
  function row(e){
    const date=new Date(e.at).toLocaleTimeString();
    const action=e.read?'Mark unread':'Mark read';
    return '<article class="notice-row '+(e.read?'read':'unread')+'">'+
      '<span class="network-glyph">'+icon(e.alert?'triangle-alert':categories[e.category],21)+'</span>'+
      '<div class="notice-body"><div class="row notice-meta"><span class="eyebrow">'+h(e.category)+'</span><span>'+h(date)+'</span>'+
      (e.alert?'<strong>Needs attention</strong>':'')+(e.read?'':'<span class="new-dot" role="img" aria-label="Unread"></span>')+'</div>'+
      '<h2>'+h(e.title)+'</h2><p class="network-caption">'+h(e.detail)+'</p></div>'+
      '<div class="notice-links"><button class="link" data-read="'+e.id+'" aria-label="'+action+' · '+h(e.title)+'">'+action+'</button>'+
      link(e.route,names[e.route])+'</div></article>';
  }
  function draw(){
    const all=inbox.list(),unread=inbox.list('unread').length,alerts=inbox.list('alert').length;
    const visible=inbox.list($('notify-filter').value,$('notify-category').value);
    $('net-summary').innerHTML=statusCard('bell','Router activity',
      alerts?'Review your alerts':unread?'New updates':'All caught up','Updates every '+interval/1000+' seconds.',
      stat('Updates',String(all.length))+stat('Unread',String(unread))+stat('Alerts',String(alerts)),alerts?null:true);
    $('notify-all').disabled=!unread;
    const html=visible.map(row).join('')||'<div class="empty">'+icon('circle-check',26)+'<h2>No matching notifications</h2>'+
      '<button class="link" id="show-notices">Show all updates</button></div>';
    const list=$('notify-list');
    const version=visible.map(e=>[e.id,e.read,e.alert].join(':')).join(',');
    if(list.dataset.version!==version){
      list.innerHTML=html;
      list.dataset.version=version;
      if($('show-notices'))$('show-notices').onclick=()=>{Segments.set('notify-filter','');Segments.set('notify-category','');draw()};
    }
  }
  async function read(){
    if(location.protocol!=='https:'){state('HTTPS required','Use the router’s HTTPS address to read notifications.','weak');root.replaceChildren();return}
    if(!inbox){
      const [api,core]=await Promise.all([L.require('simplify.adapter'),L.require('simplify.monitor')]);
      adapter=api;inbox=core.inbox();
    }
    const s=await adapter.read();
    inbox.update(s);
    if(!$('notify-list'))setup();
    draw();
    state(s.warnings.length?'Partial data':'Live data','',s.warnings.length?'weak':'');
  }
  start(read,interval);
  window.addEventListener('pagehide',()=>{inbox=null;root.replaceChildren()});
})();
