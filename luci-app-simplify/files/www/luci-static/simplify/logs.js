'use strict';
(()=>{
  const {$,icon,h,link,state,start}=SW;
  const {statusCard,stat,option}=NetSettings;
  const root=$('logs'),limit=15;
  let model,fs,records=[],page=0;
  function render(){
    root.innerHTML='<header class="hero spread"><h1>System log</h1>'+link('diagnostics','Diagnostics')+'</header>'+
      '<section class="card ap-card" id="net-summary"></section>'+
      '<section class="card log-panel"><div class="spread log-header"><h2>Recent events</h2>'+
      '<label class="row" for="log-live">Refresh every 15s<input type="checkbox" id="log-live" class="switch" role="switch"></label>'+
      '<button class="btn" type="button" id="log-copy" disabled>Copy filtered logs</button></div>'+
      '<div class="find-bar"><label class="find">'+icon('search')+'<input type="search" id="log-search" maxlength="100" autocomplete="off" placeholder="Search messages" aria-label="Search log"></label>'+
      '<select id="log-level" aria-label="Severity"><option value="">All levels</option>'+
      '<option value="error">Errors</option><option value="warning">Warnings</option><option value="notice">Notice</option><option value="info">Info</option><option value="debug">Debug</option></select>'+
      '<select id="log-source" aria-label="Service"></select></div>'+
      '<div class="spread log-count"><span id="log-count" role="status"></span><button class="link" id="log-reset">Clear filters</button></div>'+
      '<div class="network-caption" role="status" id="log-copy-status"></div>'+
      '<textarea id="log-copy-text" aria-label="Filtered log entries" rows="5" readonly hidden spellcheck="false" autocomplete="off"></textarea>'+
      '<div id="log-results"></div><footer class="spread" id="log-pager"><button class="btn" id="log-prev">Newer</button>'+
      '<span class="network-caption" id="log-page"></span><button class="btn" id="log-next">Older</button></footer></section>'+
      '<p class="network-caption diag-footer">Router time · Newest first. Common sensitive details are hidden. Review messages before sharing.</p>';
    function reset(){page=0;list()}
    $('log-search').oninput=reset;
    $('log-level').onchange=$('log-source').onchange=reset;
    $('log-reset').onclick=()=>{$('log-search').value=$('log-level').value=$('log-source').value='';reset()};
    $('log-prev').onclick=()=>{page--;list();$('log-count').scrollIntoView({block:'start'})};
    $('log-next').onclick=()=>{page++;list();$('log-count').scrollIntoView({block:'start'})};
  }
  function prepareCopy(rows){
    const button=$('log-copy'),status=$('log-copy-status'),fallback=$('log-copy-text');
    status.textContent='';
    fallback.value='';
    fallback.hidden=true;
    button.disabled=!rows.length;
    button.title=rows.length?'Copy all '+rows.length+' matching events across pages':'No events to copy';
    button.onclick=async function copy(){
      if(!rows.length||button.disabled)return;
      // Use only the same masked fields displayed in the table, across all matching pages.
      const text=rows.map(e=>[e.stamp,e.source,e.level,e.message].join('\t')).join('\n');
      button.disabled=true;
      status.textContent='';
      fallback.value='';
      fallback.hidden=true;
      try{
        await navigator.clipboard.writeText(text);
        if(button.onclick===copy)status.textContent='Copied '+rows.length+(rows.length===1?' event.':' events.')+' Review before sharing.';
      }catch{
        if(button.onclick!==copy||!button.isConnected)return;
        status.textContent='Clipboard unavailable. Use Copy on your device to copy the selected text.';
        fallback.value=text;
        fallback.hidden=false;
        fallback.select();
      }finally{
        if(button.onclick===copy)button.disabled=false;
      }
    };
  }
  function list(){
    const q=$('log-search').value,level=$('log-level').value,source=$('log-source').value;
    const rows=model.filter(records,q,level,source);
    prepareCopy(rows);
    const total=rows.length,pages=Math.ceil(total/limit);
    page=Math.max(0,Math.min(page,pages-1));
    const first=page*limit,visible=rows.slice(first,first+limit);
    $('log-count').textContent=total?(first+1)+'–'+(first+visible.length)+' of '+total+' events':'0 events';
    $('log-reset').hidden=!(q||level||source);
    $('log-results').innerHTML=visible.map(e=>'<article class="log-row"><div><strong>'+h(e.source)+'</strong><small>'+h(e.stamp)+'</small></div>'+
      '<span class="diag-result '+e.group+'">'+h(e.level)+'</span><p>'+h(e.message)+'</p></article>').join('')||
      '<p class="empty">'+(records.length?'No events match these filters.':'The log is empty.')+'</p>';
    $('log-pager').hidden=pages<2;
    $('log-prev').disabled=page<=0;$('log-next').disabled=page>=pages-1;
    $('log-page').textContent=(page+1)+' / '+pages;
  }
  async function read(){
    if(location.protocol!=='https:'){
      state('HTTPS required','Use the router’s HTTPS address to read the log.','weak');root.replaceChildren();return;
    }
    if(!fs)[fs,model]=await Promise.all([L.require('fs'),L.require('simplify.diagnostic')]);
    const result=await fs.exec('/usr/libexec/smarterwifi-diagnostics-logs',[]);
    if(result?.code!==0)throw new Error();
    records=model.events(result.stdout||'');
    if(!$('log-search'))render();
    const selected=$('log-source').value;
    const services=new Set(records.map(e=>e.source));
    if(selected)services.add(selected);
    $('log-source').innerHTML=option('','All services',selected)+[...services].sort().map(v=>option(v,v,selected)).join('');
    const count=group=>String(records.filter(e=>e.group===group).length);
    $('net-summary').innerHTML=statusCard('logs','Router activity','System events','Latest 120 entries from OpenWrt.',
      stat('Events',String(records.length))+stat('Warnings',count('warning'))+stat('Errors',count('error')));
    list();state();
  }
  const refresh=start(read);
  const timer=setInterval(()=>{if($('log-live')?.checked)refresh()},15000);
  window.addEventListener('pagehide',()=>{clearInterval(timer);records=[];root.replaceChildren()});
})();
