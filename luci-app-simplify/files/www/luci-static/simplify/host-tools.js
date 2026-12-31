'use strict';
const HostTools=(()=>{
  const options=[['ping','Ping'],['trace','Traceroute'],['dns','DNS lookup']];
  const tips={
    ping:'Send three requests to check whether the host responds.',
    trace:'Follow the route to a host, up to 12 hops. Some routers do not reply.',
    dns:'Resolve a name or look up the name associated with an IP address.'
  };
  function valid(host){
    if(typeof host!=='string'||host.length>253||!host||/[^a-zA-Z0-9.:-]/.test(host))return false;
    if(host.includes(':')){
      if(!/^[0-9a-f:.]+$/i.test(host))return false;
      try{return new URL('http://['+host+']/').hostname.startsWith('[')}catch{return false}
    }
    const labels=host.split('.');
    if(/^[\d.]+$/.test(host))return labels.length===4&&labels.every(s=>/^(?:0|[1-9]\d{0,2})$/.test(s)&&Number(s)<=255);
    return !/^(?:\d+|0x[0-9a-f]+)$/i.test(labels.at(-1))&&
      labels.every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s));
  }
  function markup(){
    const {header,field}=NetSettings;
    return '<section class="card network-card" id="host-tools">'+header('activity','Network tools')+
      '<form id="host-form" novalidate autocomplete="off">'+
      Segments.group('host-tool','Network tool',options,'ping')+
      '<p class="network-caption" id="host-tip">'+tips.ping+'</p>'+
      '<div class="host-entry">'+field('host-target','Host name or IP address','localhost','example.com','maxlength="253" required aria-describedby="host-caption host-status"')+
      '<button class="btn primary" type="submit" id="host-run">Run</button></div>'+
      '<p class="network-caption" id="host-caption">Tests run from the router. Use localhost to test the router itself.</p>'+
      '<p id="host-status" role="status" aria-live="polite"></p>'+
      '<pre id="host-output" tabindex="0" aria-label="Diagnostic output" dir="ltr" hidden></pre>'+
      NetSettings.adminLink('Advanced diagnostics','Open LuCI diagnostics')+'</form></section>';
  }
  class Notice extends Error {}
  function invocation(tool,host){
    if(!valid(host))throw new Notice('Enter a valid host name or IP address.');
    const family=host.includes(':')?'-6':'-4';
    if(tool==='ping')return ['ping',[family,'-c','3','-W','1',host]];
    if(tool==='trace')return ['traceroute',[family,'-q','1','-w','1','-n','-m','12',host]];
    if(tool==='dns')return ['nslookup',[host]];
    throw new Notice('Choose a network tool.');
  }
  const allowed=()=>location.protocol==='https:'&&!!NetSettings.adminLink('Advanced diagnostics','LuCI diagnostics');
  const denied='Sign in over HTTPS with LuCI network diagnostics access.';
  async function execute(tool,target){
    const [command,args]=invocation(tool,target);
    if(!allowed())throw new Notice(denied);
    const [rpc,fs]=await Promise.all([L.require('rpc'),L.require('fs')]);
    const sid=rpc.getSessionID();
    if(!/^[a-f0-9]{32}$/i.test(sid)||/^0+$/.test(sid))throw new Notice(denied);
    const access=rpc.declare({object:'session',method:'access',params:['scope','object','function'],reject:true});
    const ok=await Promise.all(['/bin/','/usr/bin/'].map(dir=>access('file',dir+command,'exec')));
    if(!ok.some(result=>result?.access===true)||sid!==rpc.getSessionID())throw new Notice(denied);
    // The same CGI transport as LuCI Network → Diagnostics, including stderr.
    return fs.exec_direct(command,args,'text',false,true);
  }
  async function run(tool,target){
    let timer;
    try{
      return await Promise.race([execute(tool,target),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Notice('No result after 20 seconds. Check the host and router connection.')),20000);
      })]);
    }finally{clearTimeout(timer)}
  }
  function mount(){
    const form=document.getElementById('host-form');
    const get=id=>form.querySelector('#host-'+id);
    const tool=get('tool'),host=get('target'),output=get('output'),status=get('status');
    const actions=form.querySelectorAll('button,input');
    let running=false;
    function note(message,error=false){
      status.textContent=message;
      status.classList.toggle('host-error',error);
    }
    function clear(){
      output.hidden=true;
      output.textContent='';
      note('');
      host.removeAttribute('aria-invalid');
      get('tip').textContent=tips[tool.value]||'';
    }
    if(!allowed()){
      actions.forEach(el=>el.disabled=true);
      note(denied,true);
      return;
    }
    tool.onchange=host.oninput=clear;
    form.onsubmit=async event=>{
      event.preventDefault();
      if(running)return;
      clear();
      const target=host.value.trim(),choice=options.find(([key])=>key===tool.value);
      if(!choice||!valid(target)){
        host.setAttribute('aria-invalid','true');
        note('Enter one host name or IP address, without a port or URL.',true);
        host.focus();
        return;
      }
      running=true;
      actions.forEach(el=>el.disabled=true);
      output.setAttribute('aria-busy','true');
      note('Running '+choice[1].toLowerCase()+'…');
      try{
        const result=await run(choice[0],target);
        const clipped=result.length>12288;
        output.textContent=result.slice(0,12288).trim()||'No output returned.';
        output.hidden=false;
        note(choice[1]+' · '+target+(clipped?' · Output truncated':''));
      }catch(e){
        note(e instanceof Notice?e.message:'The test could not run. Check your connection or try LuCI diagnostics.',true);
      }finally{
        running=false;
        output.removeAttribute('aria-busy');
        actions.forEach(el=>el.disabled=false);
      }
    };
  }
  return {markup,mount};
})();
