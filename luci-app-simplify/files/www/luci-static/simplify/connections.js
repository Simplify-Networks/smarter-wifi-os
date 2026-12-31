'use strict';
(() => {
  const {$,h,icon,link,facts,start,state,dialog,stat,statusCard}=SW;
  const page=$('maincontent').dataset.page, root=$(page);
  const seconds=Math.max(5,Number(L.env.pollinterval)||5);
  const history=new Map();
  const heading=(title,caption)=>'<header class="hero"><h1>'+title+'</h1><p class="muted">'+caption+'</p></header>';
  const group=(...links)=>links.some(Boolean)?'<div class="group row">'+links.join('')+'</div>':'';
  const pill=(text,active=false)=>'<span class="pill"><i class="dot '+(active?'':'idle')+'"></i>'+h(text)+'</span>';
  const subtitle=(glyph,title)=>'<h2 class="row">'+icon(glyph,21)+h(title)+'</h2>';
  const note=text=>'<p class="muted connection-note">'+h(text)+'</p>';
  function native(title,label){
    const href=document.querySelector('#nav [title="'+title+'"]')?.href;
    return href?'<a class="btn primary row" href="'+h(href)+'">'+h(label)+'</a>':'';
  }
  const up=value=>value===null?'Unknown':value?'Up':'Down';
  function duration(n){
    if(n===null)return null;
    const m=Math.floor(n/60),hours=Math.floor(m/60);
    return hours>=24?Math.floor(hours/24)+'d '+hours%24+'h':hours?hours+'h '+m%60+'m':m?m+'m':Math.floor(n)+'s';
  }
  function unavailable(title,description){
    return '<section class="card signal"><div class="spread"><h2>'+title+'</h2>'+pill('Unavailable')+'</div>'+
      '<div class="connection-empty">'+icon('signal',40)+'<p class="muted">'+h(description)+'</p></div></section>';
  }
  function mobile(rows){
    const title='<header class="hero spread"><h1>Mobile network</h1>'+link('internet','Internet settings')+'</header>';
    const online=rows.filter(row=>row.up), routes=online.filter(row=>row.routed);
    const current=routes[0]||online[0]||rows[0];
    const unknown=rows.some(row=>row.up===null);
    const active=online.length?true:!current||unknown?null:false;
    const tag=!current?'Unavailable':active?'Cellular link up':unknown?'Status unknown':'Cellular link down';
    const summary=statusCard('antenna',tag,current?.name||'Mobile broadband',
      current?[current.proto.toUpperCase(),current.device].filter(Boolean).join(' · '):'No mobile interface reported',
      stat('Interfaces',rows.length)+stat('Active',unknown?null:online.length)+stat('Default routes',unknown?null:routes.length),active);
    return title+'<section class="card ap-card" id="net-summary">'+summary+'</section>'+
      '<div class="grid2">'+unavailable('Signal strength',rows.length?
      'The mobile interface does not provide cellular signal readings through LuCI.':
      'Connect a supported modem and configure it in LuCI.')+
      '<section class="card">'+subtitle('antenna','Mobile connection')+
      (rows.length?rows.map(row=>facts([['Interface',row.name],['Protocol',row.proto.toUpperCase()],
        ['Device',row.device],['Link',up(row.up)],['Default route',row.routed?'Present':'None'],
        ['Uptime',row.up?duration(row.uptime):null]])).join(''):
        facts([['SIM status','Unavailable'],['Provider','Unavailable']]))+
      note('SIM and radio details require modem support. Check your provider’s settings before changing the interface.')+
      group(native('Interfaces','LuCI interfaces'))+'</section></div>';
  }

  function chart(samples,index){
    if(samples.length<2)return '<p class="small muted">Collecting signal readings…</p>';
    const lo=Math.min(...samples)-2,hi=Math.max(...samples)+2;
    const coords=samples.map((dbm,i)=>[3+i*468/(samples.length-1),Math.round(82-(dbm-lo)*74/(hi-lo))]);
    const points=coords.map(p=>p.join(',')).join(' ');
    return '<div class="graph"><svg class="plot" viewBox="0 0 480 90" preserveAspectRatio="none" role="img" aria-label="Signal from '+Math.min(...samples)+' to '+Math.max(...samples)+' dBm">'+
      '<defs><linearGradient id="mesh-fill-'+index+'" x1="0%" x2="0%" y1="0%" y2="100%"><stop offset="0%" stop-color="var(--accent)" stop-opacity=".51"/><stop offset="100%" stop-color="var(--accent)" stop-opacity=".01"/></linearGradient></defs>'+
      '<path d="M3 90 L'+points+' L471 90Z" fill="url(#mesh-fill-'+index+')"/>'+
      '<polyline points="'+points+'" vector-effect="non-scaling-stroke" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8"/>'+
      '</svg><i class="plotend" style="top:'+100*coords.at(-1)[1]/90+'%"></i></div>';
  }
  function signal(row,index){
    const dbm=row.signal;
    if(dbm===null){
      history.delete(row.device);
      return unavailable('Mesh signal',row.peers===0?'No peers are connected to this mesh interface.':'No peer signal was reported by this driver.');
    }
    const samples=history.get(row.device)||[];
    samples.push(dbm);
    if(samples.length>40)samples.shift();
    history.set(row.device,samples);
    const strength=[-90,-80,-70,-60].filter(n=>dbm>=n).length+1;
    const bars=[1,2,3,4,5].map(i=>'<i style="height:'+(i*4+2)+'px;opacity:'+(i<=strength?1:.15)+'"></i>').join('');
    return '<section class="card signal"><div class="spread"><h2>Mesh signal</h2>'+pill('Live',true)+'</div>'+
      '<div class="signalbody"><div class="number">'+h(dbm)+'<small>dBm</small></div><span class="bars" aria-hidden="true">'+bars+'</span></div>'+
      '<div class="small muted">Strongest peer on '+h(row.device)+'</div><div class="chart-header spread"><span class="eyebrow">Last 40 readings</span>'+
      '<button type="button" class="link row" data-mesh-info>Details '+icon('chevron-right',15)+'</button></div>'+chart(samples,index)+'</section>';
  }
  function mesh(data){
    for(const name of history.keys())if(!data.mesh.some(row=>row.device===name))history.delete(name);
    const title=heading('Mesh Wi-Fi','Review wireless mesh links and the signal from nearby peers.');
    const controls=group(native('Advanced wireless','Advanced wireless'),link('wifi','Wi-Fi settings'));
    if(!data.mesh.length)return title+'<div class="grid2">'+unavailable('Mesh signal',data.partial?
      'Some wireless interfaces could not be read. Refresh to check again.':
      'OpenWrt reported no active 802.11s mesh interface. A mesh link needs compatible radios and firmware.')+
      '<section class="card">'+subtitle('waypoints','Wireless coverage')+
      facts([['Mesh interfaces',data.partial?'Unknown':'None reported'],['Access points reported',data.aps]])+
      note('Use Advanced wireless to review the radio mode and mesh configuration.')+controls+'</section></div>';
    return title+'<div class="stack">'+data.mesh.map((row,index)=>
      '<div class="grid2">'+signal(row,index)+'<section class="card">'+subtitle('waypoints','Mesh connection')+
      facts([['Interface',row.device],['Mode','802.11s'],['Frequency',row.frequency?row.frequency+' MHz':null],
        ['Channel',row.channel],['Associated peers',row.peers]])+controls+'</section></div>').join('')+'</div>';
  }

  root.addEventListener('click',event=>{
    if(event.target.closest('[data-mesh-info]'))dialog('Mesh signal',
      '<p>A value closer to zero means a stronger received signal. Each point shows the strongest peer at that moment. The peer can change between samples.</p>'+
      '<p>Move the units closer together if the link drops frequently. Readings update every '+seconds+' seconds while this page is visible.</p>');
  });
  const views={mobile,mesh};
  let source;
  start(async()=>{
    source??=await L.require('simplify.connections');
    let data;
    try{data=await source[page]()}catch(error){history.clear();throw error}
    const body=views[page](data);
    // Preserve focus when polling updates a link or graph.
    const selector='button,a';
    const focus=[...root.querySelectorAll(selector)].indexOf(document.activeElement);
    root.innerHTML=body;
    if(focus>=0)root.querySelectorAll(selector)[focus]?.focus({preventScroll:true});
    state(data.partial?'Partial data':'Live data',data.partial?'Some wireless readings are unavailable.':'',data.partial?'weak':'');
  },seconds*1000);
})();
