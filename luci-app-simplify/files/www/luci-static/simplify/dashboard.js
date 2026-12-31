'use strict';
// No writes. All measurements are obtained by LuCI's own session-bound RPC client.
(() => {
  const $ = id => document.getElementById(id);
  const goto = (view, label) => SW.link(view,label);
  const interval = Math.max(5, Number(L.env.pollinterval) || 5);
  let adapter, previous = null, getting = false, history = [], selected = '', timer, current;
  const finite = Number.isFinite;
  const display = text => String(text ?? '—').replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const ico = (name, size=18) => '<svg class="ico" width="'+size+'" height="'+size+'" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">'+ICONS[name]+'</svg>';
  const duration = value => {
    if(!finite(value)) return '—';
    const days=Math.floor(value/86400),hours=Math.floor(value%86400/3600),minutes=Math.floor(value%3600/60);
    return days ? days+'d '+hours+'h' : hours ? hours+'h '+minutes+'m' : minutes+'m '+Math.floor(value%60)+'s';
  };
  function bytes(n){
    if(!finite(n))return '—';
    const order=Math.min(4,Math.floor(Math.log(Math.max(1,n))/Math.log(1024)));
    return (n / 1024**order).toLocaleString(undefined,{maximumFractionDigits:1})+' '+['B','KiB','MiB','GiB','TiB'][order];
  }
  function speed(n){
    if(!finite(n))return ['—',''];
    const i=n>=1e9?3:n>=1e6?2:n>=1000?1:0;
    return [(n/(1000**i)).toFixed(i?1:0),['bps','Kbps','Mbps','Gbps'][i]];
  }
  function measure(s, wan){
    const old=previous;
    previous={time:s.timestamp,uptime:s.uptime,wan};
    const dt=old && (s.timestamp-old.time)/1000;
    if(!old?.wan || !wan || old.wan.device!==wan.device || old.wan.name!==wan.name ||
        old.wan.up!==wan.up || !(dt>0) || dt>interval*3 || s.uptime<old.uptime || wan.uptime<old.wan.uptime) {
      history=[];return;
    }
    const rate=key=>finite(wan[key]) && finite(old.wan[key]) && wan[key]>=old.wan[key] ?
      (wan[key]-old.wan[key])*8/dt:null;
    const rx=rate('rxBytes'), tx=rate('txBytes');
    if(rx===null || tx===null || !wan.up){history=[];return}
    history.push({rx,tx,t:s.timestamp}); if(history.length>40)history.shift();
  }
  const facts=rows=>'<div class="facts">'+rows.map(([label,value])=>'<div class="spread"><span class="muted">'+display(label)+'</span><span>'+display(value)+'</span></div>').join('')+'</div>';
  function action(page,body,classes){
    const target=document.querySelector('#nav [data-view="'+page+'"]');
    if(!target)return '<div class="'+classes+'">'+body+'</div>';
    return '<a class="'+classes+'" href="'+display(target.href)+'">'+body+'</a>';
  }
  function metric(label,symbol,value,unit,detail,bar=''){
    const body='<span class="eyebrow">'+ico(symbol,16)+label+'</span><span class="number">'+
      display(value)+'<small>'+display(unit)+'</small></span>'+bar+'<span class="small muted">'+display(detail)+'</span>';
    return action(symbol==='cpu'||symbol==='clock-3'?'system':'traffic',body,'card metric');
  }
  function networkMap(s,wan) {
    const node=(page,glyph,label,value)=>action(page,'<span class="node">'+ico(glyph,26)+'</span><b>'+label+
      '</b><span class="small muted">'+display(value)+'</span>','map-node');
    const known=s.wifi.length && s.wifi.every(w=>finite(w.clientCount));
    const associated=known?s.wifi.reduce((sum,w)=>sum+w.clientCount,0):null;
    const clients=known?associated+' on Wi-Fi':s.warnings.includes('luci-rpc.getDHCPLeases')?'Unknown':s.leases.length+' leases';
    const wire=(state)=>'<div class="wire '+state+'" aria-hidden="true"></div>';
    return '<section class="card map"><div class="spread">'+heading('network','Network map')+goto('diagnostics','Run diagnostics')+'</div>'+
      '<div class="mapflow">'+node('internet','globe','WAN',wan?.up?wan.device:wan?.up===false?'Down':'Unknown')+
      wire(wan?.up?'':wan?.up===false?'offline':'pending')+node('system','router','Router',s.hostname)+
      wire(associated?'':'idle')+node('devices','monitor-smartphone','Devices',clients)+'</div></section>';
  }
  const heading=(glyph,title)=>'<h2>'+ico(glyph,20)+title+'</h2>';
  function chart(wan){
    const max=Math.max(1,...history.flatMap(r=>[r.rx,r.tx]));
    const first=history[0]?.t,elapsed=(history.at(-1)?.t-first)||1;
    let graph;
    if(history.length<2){
      const status=!wan||wan.up!==true?'No active interface':wan.rxBytes==null||wan.txBytes==null?'Traffic counters unavailable':'Collecting traffic samples…';
      graph='<span class="small muted">'+status+'</span>';
    }else{
      const path=k=>history.map((r,i)=>(i?'L':'M')+Math.round(600*(r.t-first)/elapsed)+' '+(150-135*r[k]/max).toFixed(2)).join(' ');
      graph='<svg viewBox="0 0 600 156" preserveAspectRatio="none" role="img" aria-label="Receive and transmit traffic history"><defs><linearGradient id="area" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="var(--accent)" stop-opacity=".28"/><stop offset="100%" stop-color="var(--accent)" stop-opacity=".02"/></linearGradient></defs>'+
        '<path d="'+path('rx')+' L600 156 H0Z" fill="url(#area)"/>'+
        ['rx','tx'].map((key,i)=>'<path d="'+path(key)+'" fill="none" stroke="'+(i?'var(--muted)':'var(--accent)')+'" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-width="2" '+(i?'stroke-dasharray="5,3"':'')+'/>').join('')+'</svg>';
    }
    return '<section class="card traffic"><div class="spread labelled">'+heading('activity','WAN traffic')+
      '<span class="pill">'+display(wan?.device||'No uplink')+'</span></div><div class="legend"><span><i></i>Download</span><span><i></i>Upload</span></div>'+
      '<div class="chart">'+graph+'</div><div class="spread graph-scale muted"><span>'+(history.length<2?'Updates every '+interval+' s':Math.round(elapsed/1000)+' seconds ago')+
      '</span><span>'+(history.length>1?'Peak '+speed(Math.max(...history.flatMap(r=>[r.rx,r.tx]))).join(' ')+' · Now':'')+'</span></div></section>';
  }
  function wireless(s){
    const rows=s.wifi.map(w=>'<div class="liveitem"><div class="spread"><span class="link-name">'+display(w.ssid||w.device)+'</span><span class="pill">'+display(w.band||w.device)+'</span></div><div class="muted small">'+display(w.device)+' · Channel '+display(w.channel)+' · '+display(w.clientCount)+' associated</div></div>').join('');
    return '<section class="card">'+'<div class="spread">'+heading('wifi','Wi-Fi networks')+goto('wifi','Manage')+'</div>'+(rows||'<p class="sub">'+(s.warnings.some(w=>w.startsWith('iwinfo'))?'Wireless telemetry unavailable on this router.':'No active Wi-Fi access points reported.')+'</p>')+'</section>';
  }
  function leases(s){
    return '<section class="card"><div class="spread">'+heading('monitor-smartphone','DHCP leases')+'<span class="pill">'+(s.warnings.includes('luci-rpc.getDHCPLeases')?'—':s.leases.length)+'</span></div>'+
      (s.warnings.includes('luci-rpc.getDHCPLeases')?'<p class="sub">Lease details unavailable.</p>':s.leases.length?
        '<p class="sub">A lease can remain after a device disconnects.</p>'+s.leases.map(l=>'<div class="liveitem"><div class="link-name">'+display(l.name||l.mac||'Unnamed client')+'</div><span class="muted small">'+display(l.ip)+'</span></div>').join(''):
        '<p class="sub">No DHCP leases reported.</p>')+'<div class="devices-link spread">'+goto('devices','View connected devices')+goto('network','Manage DHCP')+'</div></section>';
  }
  function render(s,addSample){
    const wan=s.wan.find(w=>w.name===selected)||s.wan.find(w=>w.up&&(w.default4||w.default6))||s.wan.find(w=>w.up)||s.wan[0];
    if(addSample)measure(s,wan);
    const status=wan?.up===true?'WAN link is up':wan?.up===false?'WAN link is down':'No WAN detected';
    const route=wan?.default4||wan?.default6;
    const option=s.wan.length>1?'<select id="wan-choice" aria-label="WAN interface">'+s.wan.map(w=>'<option value="'+display(w.name)+'" '+(w===wan?'selected':'')+'>'+display(w.name)+' · '+display(w.proto?.toUpperCase())+'</option>').join('')+'</select>':'';
    const mem=s.memory,percent=mem.total&&finite(mem.used)?Math.round(100*mem.used/mem.total):null;
    const bar=percent===null?'':'<span class="track"><i style="display:block;width:'+percent+'%"></i></span>';
    const [rx,ru]=speed(history.at(-1)?.rx),[tx,tu]=speed(history.at(-1)?.tx);
    const load=s.load.map(n=>finite(n)?n.toFixed(2):'—').join(' / ');
    const active=document.activeElement?.id==='wan-choice';
    const links=()=>[...$('dashboard').querySelectorAll('a')];
    const focused=links().indexOf(document.activeElement);
    $('dashboard').innerHTML='<div class="hero spread"><div><div class="eyebrow row"><i class="dot '+(wan?.up?'':'offline')+'"></i>'+display(s.hostname??'Router')+'</div>'+
      '<h1>'+status+'</h1><p class="muted">'+(wan?display([wan.name,wan.proto?.toUpperCase(),wan.ipv4[0]||wan.ipv6[0]].filter(Boolean).join(' · ')):'No uplink interface was reported.')+'</p></div><div class="row heroactions">'+option+
      action('support',ico('sparkles')+'Ask Claudia','btn row')+
      action('traffic','Traffic monitor','btn primary row')+'</div></div>'+
      '<div class="stack"><div class="summary">'+chart(wan)+
      metric('Download','arrow-down',rx,ru,bytes(wan?.rxBytes)+' received')+metric('Upload','arrow-up',tx,tu,bytes(wan?.txBytes)+' sent')+
      metric('Memory used','cpu',percent,'%',bytes(mem.used)+' of '+bytes(mem.total),bar)+metric('Uptime','clock-3',duration(s.uptime),'','Since router boot')+
      '</div>'+networkMap(s,wan)+'<div class="grid2"><section class="card"><div class="spread">'+heading('globe','Uplink')+goto('internet','Internet settings')+'</div>'+facts([
        ['Interface',wan?.name],['Device',wan?.device],['Default route',wan?(route?'Present':'None'):'—'],['IPv4',wan?.ipv4.join(', ')||null],['IPv6',wan?.ipv6.join(', ')||null],['DNS',wan?.dns.join(', ')||null]
      ])+'<p class="sub">Link status is local. Internet access is not tested.</p></section><section class="card"><div class="spread">'+heading('router','Router')+goto('firewall','Firewall')+'</div>'+facts([
        ['Model',s.model||s.board],['Hostname',s.hostname],['Firmware',s.firmware],['Kernel',s.kernel],['Load averages',load]
      ])+'<p class="sub">Load averages cover 1, 5 and 15 minutes.</p><div class="spread system-links">'+goto('system','System settings')+goto('firmware','Firmware')+'</div></section></div><div class="grid2">'+wireless(s)+leases(s)+'</div></div>';
    if(focused>=0)links()[focused]?.focus({preventScroll:true});
    if($('wan-choice')){
      $('wan-choice').onchange=e=>{selected=e.target.value;history=[];previous=null;render(current,true)};
      if(active)$('wan-choice').focus({preventScroll:true});
    }
    const partial=s.warnings.some(w=>!w.startsWith('iwinfo')&&!w.startsWith('luci-rpc'));
    $('state').innerHTML='<i class="dot '+(partial?'weak':'')+'"></i>'+(partial?'Partial data':'Live data');
    $('updated').textContent='Updated '+new Date(s.timestamp).toLocaleTimeString();
    $('data-error').hidden=!partial;
    $('data-error').textContent=partial?'Some router readings are unavailable. Check the session and LuCI read permissions.':'';
  }
  async function refresh(){
    if (getting || document.hidden) return;
    getting=true;
    $('refresh').disabled=true;
    $('refresh').classList.add('rotating');
    try {
      adapter??=await L.require('simplify.adapter');
      const data=await adapter.read();
      current=data;
      render(data,true);
    }catch(error){
      history=[];previous=null;current=null;
      $('dashboard').replaceChildren();
      $('data-error').innerHTML='Router data unavailable. Check your local connection and <a href="'+display(L.url('admin','simplify'))+'">sign in again</a>.';
      $('data-error').hidden=false;
      $('state').textContent='Disconnected';$('updated').textContent='';
    }finally{
      $('refresh').disabled=false;$('refresh').classList.remove('rotating');getting=false;
    }
  }
  function start(){clearInterval(timer);refresh();timer=setInterval(refresh,interval*1000)}
  $('refresh').onclick=refresh;
  document.addEventListener('visibilitychange',()=>document.hidden?clearInterval(timer):start());
  window.addEventListener('pagehide',()=>clearInterval(timer));
  window.addEventListener('pageshow',ev=>{if(ev.persisted)location.reload()});
  // Let LuCI initialise its request interceptors, session expiry and ubus path first.
  if (L.loaded) start(); else document.addEventListener('luci-loaded', start, {once:true});
})();
