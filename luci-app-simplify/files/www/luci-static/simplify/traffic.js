'use strict';
(()=>{
  const {$,h,icon,state,start,link}=SW;
  const {option,header,time,stat,statusCard}=NetSettings;
  const root=$('traffic'),interval=1000*Math.max(5,Number(L.env.pollinterval)||5);
  let adapter,meter,items=[],paused=false,selected='',range=60;
  const stamp=t=>new Date(t).toLocaleTimeString();
  function quantity(n,base,units){
    if(!Number.isFinite(n))return ['—',''];
    const i=Math.min(units.length-1,Math.floor(Math.log(Math.max(n,1))/Math.log(base)));
    return [(n/(base**i)).toLocaleString(undefined,{maximumFractionDigits:i?2:1}),units[i]];
  }
  const speed=n=>quantity(n,1000,['bps','Kbps','Mbps','Gbps','Tbps']);
  const bytes=n=>quantity(n,1024,['B','KiB','MiB','GiB','TiB','PiB']).join(' ');
  function plot(view,message){
    if(!view.elapsed)return '<p class="network-caption graph-msg" role="status">'+h(message)+'</p>';
    const {points,elapsed}=view,top=Math.max(1,view.rx.peak,view.tx.peak);
    const path=key=>points.map((p,i)=>{
      const x=(800*(p.to-points[0].from)/elapsed).toFixed(2);
      const y=(168-154*p[key]/top).toFixed(2);
      return (i?'V':'M0 ')+y+'H'+x;
    }).join('');
    const first=stamp(points[0].from),last=stamp(points.at(-1).to);
    return '<div class="spread graph-scale"><span>'+h(speed(top).join(' '))+'</span><span>'+points.length+
      (points.length===1?' interval':' intervals')+'</span></div>'+
      '<div class="rate-grid"><svg viewBox="0 0 800 175" preserveAspectRatio="none" role="img" aria-label="Download and upload rates by sample interval">'+
      '<defs><linearGradient id="rx-fill" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="var(--accent)" stop-opacity=".22"/><stop offset="100%" stop-color="var(--accent)" stop-opacity=".015"/></linearGradient></defs>'+
      '<path d="'+path('rx')+'V175H0Z" fill="url(#rx-fill)"/>'+
      '<path d="'+path('rx')+'" stroke="var(--accent)" fill="none" vector-effect="non-scaling-stroke" stroke-width="2.5"/>'+
      '<path d="'+path('tx')+'" stroke="var(--muted)" fill="none" vector-effect="non-scaling-stroke" stroke-width="2.5" stroke-dasharray="7 4"/></svg></div>'+
      '<div class="spread graph-scale"><span>'+h(first)+'</span><span>'+h(last)+'</span></div>';
  }
  function metric(key,label,glyph,stats,total){
    const [amount,unit]=speed(stats.rate);
    return '<section class="card rate-card '+key+'"><div class="spread"><span class="row eyebrow">'+icon(glyph,17)+label+
      '</span><i class="rate-key"></i></div><div class="number" id="traffic-'+key+'">'+h(amount)+'<small>'+h(unit)+'</small></div>'+
      '<div class="spread network-caption"><span>Device counter</span><strong>'+h(bytes(total))+'</strong></div>'+
      '<div class="spread network-caption"><span>Average</span><strong>'+h(speed(stats.mean).join(' '))+'</strong></div>'+
      '<div class="spread network-caption"><span>Peak</span><strong>'+h(speed(stats.peak).join(' '))+'</strong></div></section>';
  }
  function summary(row,view,unavailable){
    const offline=row?.up===false;
    const tag=paused?'Paused':!row?'No WAN':offline?'Offline':!row.up||unavailable?'Unavailable':view.elapsed?'Live':'Collecting';
    const active=paused?null:offline?false:tag==='Live'?true:null;
    const note=row?[row.name,row.device,view.elapsed?time(Math.round(view.elapsed/1000))+' sampled':''].filter(Boolean).join(' · '):'No WAN interface reported';
    // The graph clips its first interval to the window. Integrate its weighted mean (bps) over sampled milliseconds only.
    const total=key=>view?.elapsed?bytes(Math.round(view[key].mean*view.elapsed/8000)):'—';
    return statusCard('chart-area',tag,'WAN traffic',note,
      stat('Downloaded',total('rx'))+stat('Uploaded',total('tx'))+stat('Window',range/60+' min'),active);
  }
  function show(){
    const row=items.find(v=>v.name===selected)||items.find(v=>v.up)||items[0];
    const wan=$('traffic-wan');
    wan.disabled=!items.length;
    selected=row?.name||'';
    const choices=items.map(v=>option(v.name,v.name+(v.device?' · '+v.device:''),selected)).join('')||option('','No WAN','');
    if(wan.dataset.choices!==choices){wan.innerHTML=choices;wan.dataset.choices=choices}
    const view=row?meter.windowStats(row,range):null;
    const unavailable=!row?.device||![row.rx,row.tx].every(n=>Number.isSafeInteger(n)&&n>=0);
    $('net-summary').innerHTML=summary(row,view,unavailable);
    if(!row){
      $('traffic-data').innerHTML='<section class="card empty">'+icon('globe',28)+'<h2>No WAN interface reported</h2>'+link('internet','Check Internet settings')+'</section>';
      return;
    }
    const msg=!row.up?'No active connection':unavailable?'Traffic counters unavailable':paused?'Monitoring paused':'Collecting the first interval…';
    const shared=!!row.device&&items.some(v=>v!==row&&v.device===row.device);
    $('traffic-data').innerHTML='<div class="rate-cards">'+metric('rx','Download','arrow-down',view.rx,row.rx)+
      metric('tx','Upload','arrow-up',view.tx,row.tx)+'</div>'+
      '<section class="card rate-history"><div class="spread">'+header('activity','Traffic history')+
      '<span class="pill"><i class="dot '+(row.up?'':'idle')+'"></i>'+h(row.up?'Up · '+time(row.uptime):row.up===false?'Down':'Unknown')+'</span></div>'+
      '<div id="traffic-chart">'+plot(view,msg)+'</div>'+
      '<div class="rate-legend"><span><i class="rate-key"></i>Download</span><span class="tx"><i class="rate-key"></i>Upload</span></div></section>'+
      '<p class="network-caption rate-note">'+(shared?'Other interfaces share these device counters. ':'')+
      'Rates use changes in device counters every '+interval/1000+' seconds. Totals, averages and peaks cover only the time shown in the graph within the selected window. Gaps and counter resets restart the graph.</p>';
  }
  function setup(){
    root.innerHTML='<header class="hero spread"><h1>Traffic monitor</h1>'+link('internet','Internet settings')+'</header>'+
      '<section class="card ap-card" id="net-summary"></section>'+
      '<div class="spread rate-tools"><select aria-label="WAN interface" id="traffic-wan"></select>'+
      '<div class="row">'+Segments.group('traffic-range','Time window',[60,300,900].map(n=>[n,n/60+' min']),range)+
      '<button class="btn" id="traffic-pause">'+icon('pause',16)+'Pause</button></div></div><div id="traffic-data"></div>';
    $('traffic-wan').onchange=e=>{selected=e.target.value;show()};
    $('traffic-range').onchange=e=>{range=Number(e.target.value);show()};
    $('traffic-pause').onclick=()=>{
      paused=!paused;
      $('traffic-pause').innerHTML=paused?icon('refresh-cw',16)+'Resume':icon('pause',16)+'Pause';
      if(paused){
        $('state').textContent='Paused';
        show();
      }else refresh();
    };
  }
  async function read(){
    if(location.protocol!=='https:'){state('HTTPS required','Use the router’s HTTPS address to monitor traffic.','weak');root.replaceChildren();return}
    if(!meter){
      const [api,core]=await Promise.all([L.require('simplify.adapter'),L.require('simplify.monitor')]);
      adapter=api;meter=core.traffic(interval);
    }
    const s=await adapter.read().catch(e=>{meter.clear();paused=false;throw e});
    items=meter.sample(s);
    if(!$('traffic-wan'))setup();
    show();
    const partial=s.warnings.some(k=>k.startsWith('network.'));
    state(paused?'Paused':partial?'Partial data':'Live data',partial?'Some network counters are unavailable. Check LuCI read permissions.':'',partial?'weak':'');
  }
  const refresh=start(read);
  const poll=()=>{if(!paused)refresh()};
  const timer=setInterval(poll,interval);
  document.addEventListener('visibilitychange',poll);
  window.addEventListener('pagehide',()=>{clearInterval(timer);meter?.clear();items=[]});
})();
