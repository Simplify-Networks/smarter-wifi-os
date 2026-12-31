'use strict';
(()=>{
  const {$,h,icon,state,start,link}=SW;
  const {stat,statusCard}=NetSettings;
  const root=$('diagnostics');
  let dump,fs,model;
  const labels={internet:'Internet',network:'Network settings',firewall:'Firewall',wifi:'Wi-Fi settings'};
  const head=()=>'<header class="hero spread"><h1>Diagnostics</h1><button class="btn primary" id="diagnostic-run">'+icon('activity')+'Run checks</button></header>';
  function item(row){
    const status=row.ok===null?'Unavailable':row.ok?'Passed':'Check';
    return '<article class="card diag-item"><div class="spread"><span class="network-glyph">'+icon(row.icon,22)+'</span>'+
      '<span class="diag-result '+(row.ok?'pass':row.ok===false?'warn':'')+'">'+icon(row.ok?'circle-check':row.ok===null?'info':'triangle-alert',16)+status+'</span></div>'+
      '<h2>'+h(row.title)+'</h2><p class="network-caption">'+h(row.note)+'</p>'+link(row.route,labels[row.route])+'</article>';
  }
  async function read(){
    if(location.protocol!=='https:'){
      root.replaceChildren();state('HTTPS required','Use the router’s HTTPS address to run diagnostics.','weak');return;
    }
    state('Checking');
    if($('diagnostic-run')){$('diagnostic-run').disabled=true;$('diagnostic-run').textContent='Checking…'}
    if(!dump){
      const [rpc,files,parser]=await Promise.all([L.require('rpc'),L.require('fs'),L.require('simplify.diagnostic')]);
      dump=rpc.declare({object:'network.interface',method:'dump',reject:true});
      fs=files;model=parser;
    }
    const [interfaces,report]=await Promise.all([dump().catch(()=>null),
      fs.exec('/usr/libexec/smarterwifi-diagnostics',[]).catch(()=>null)]);
    const rows=model.checks(interfaces,report?.code===0?report.stdout:null);
    const passed=rows.filter(r=>r.ok).length,issues=rows.filter(r=>r.ok===false).length,missing=rows.length-passed-issues;
    if(missing===rows.length)throw new Error();
    const title=issues?'Review your connection':missing?'Checks incomplete':'All checks passed';
    root.innerHTML=head()+'<section class="card ap-card" id="net-summary" aria-live="polite">'+
      statusCard('activity','Router health',title,'Local checks do not verify internet access.',
        stat('Passed',String(passed))+stat('Check',String(issues))+stat('Unavailable',String(missing)),issues?false:missing?null:true)+
      '</section><div id="diagnostic-results">'+rows.map(item).join('')+'</div>'+
      '<div class="spread diag-footer"><span class="row network-caption">'+icon('clock-3',17)+'Checked at '+h(new Date().toLocaleTimeString())+'</span>'+link('logs','System log')+'</div>';
    $('diagnostic-run').onclick=refresh;
    state(missing?'Partial data':'Live data','',missing?'weak':'');
  }
  const refresh=start(read);
})();
