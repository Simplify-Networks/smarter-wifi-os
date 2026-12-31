'use strict';
(() => {
  const {$,h,icon,facts,link}=SW;
  const {mount,field,check,hint,header,info,statusCard,stat,time,adminLink}=NetSettings;
  const protocol={dhcp:'Automatic IP (DHCP)',static:'Static IPv4',pppoe:'PPPoE'};
  const addressInput='inputmode="decimal" maxlength="15"';
  let source;
  function editor(s){
    return `<section class="card network-card">${header('globe','Connection')}
      ${Segments.field('proto','Connection type',[
        ['dhcp','DHCP'],['static',protocol.static],['pppoe',protocol.pppoe,!!s.manualGateway&&s.proto!=='pppoe']
      ],s.proto)}
      <div id="from-provider">${hint('Your provider assigns the WAN address automatically.')}</div>
      <div id="fixed-wan" class="ns-fields" hidden>
        <div class="ns-pair">${field('wan-ip','IPv4 address',s.address||s.currentAddress,'IPv4 address',addressInput)}
          ${field('prefix','Prefix or netmask',s.prefix||s.currentPrefix,'24',addressInput)}</div>
        ${field('gateway','Gateway',s.manualGateway||s.gateway||s.currentGateway,'Router address',addressInput+(s.manualGateway?' readonly':''))}
      </div>
      <div id="ppp-fields" class="ns-fields" hidden>
        ${field('account','PPPoE username','',s.hasUsername?'Blank keeps saved name':'Provider username','maxlength="128"')}
        <label class="ns-field" for="secret">PPPoE password
          <input type="password" id="secret" autocomplete="new-password" maxlength="128" placeholder="${s.hasPassword?'Blank keeps saved password':'Provider password'}"></label>
      </div>
      ${field('metric','Route metric',s.metric,'0','inputmode="numeric" maxlength="5"')}
      ${hint('Lower metrics take priority when several routes are available.')}
      ${s.manualGateway?`<p class="ns-note">${icon('link',16)}<span>A separate route sets the gateway to <strong>${h(s.manualGateway)}</strong>. Manage this route in LuCI before choosing PPPoE.</span></p>`:''}
    </section>
    <section class="card network-card">${header('network','DNS servers')}
      ${check('custom-dns','Use custom DNS',s.dnsMode==='custom')}
      <div id="dns-auto"><p id="dns-help" class="network-caption"></p>
        <div class="ns-well"><div class="eyebrow">Active IPv4 servers</div><div id="resolver-list"></div></div>
      </div>
      <div id="dns-custom" class="ns-fields" hidden>
        ${field('dns1','Primary DNS',s.dns[0],'IPv4 address',addressInput)}
        ${field('dns2','Secondary DNS',s.dns[1],'Optional',addressInput)}
        ${field('dns3','Third DNS',s.dns[2],'Optional',addressInput)}
        ${hint('These servers replace the DNS addresses supplied on this WAN.')}
      </div>
      <div class="ns-footlink">${adminLink('DHCP and DNS','Advanced DNS settings')}</div>
    </section>`;
  }
  function more(){
    return `<details class="card ns-details"><summary><span class="row">${icon('activity')}Connection details</span>${icon('chevron-down',17)}</summary>
      <div id="link-facts"></div></details>
      <div class="spread ns-related">${link('network','Network settings')}${adminLink('Advanced diagnostics','Open diagnostics')}</div>`;
  }
  function bind(s){
    source=s;
    const adapt=()=>{
      const proto=$('proto').value;
      $('from-provider').hidden=proto!=='dhcp';
      $('fixed-wan').hidden=proto!=='static';
      $('ppp-fields').hidden=proto!=='pppoe';
      if(proto!=='pppoe')$('account').value=$('secret').value='';
      $('dns-auto').hidden=$('custom-dns').checked;
      $('dns-custom').hidden=!$('custom-dns').checked;
      $('dns-help').textContent=proto==='static'?'Static IPv4 does not request DNS from your provider. Set custom servers if you need DNS on this interface.':
        'OpenWrt uses DNS addresses supplied by your provider when available.';
    };
    $('proto').onchange=adapt;
    $('custom-dns').onchange=adapt;
    adapt();
  }
  function draft(){
    const custom=$('custom-dns').checked;
    const dns=['dns1','dns2','dns3'].map(id=>$(id).value.trim());
    return {revision:source.revision,proto:$('proto').value,address:$('wan-ip').value.trim(),
      prefix:$('prefix').value.trim(),gateway:$('gateway').value.trim(),metric:$('metric').value.trim(),
      username:$('account').value,password:$('secret').value,
      dnsMode:custom?'custom':'auto',dns:custom?dns.filter(Boolean):[]};
  }
  function signature(){
    const d=draft();
    return JSON.stringify([d.proto,d.proto==='static'?[d.address,d.prefix,d.gateway]:[],d.metric,d.dnsMode,d.dns,
      !!d.username,!!d.password]);
  }
  function live(s,{link:wan,interfaces}){
    const up=wan?.up??null,addr=wan?.['ipv4-address']?.[0];
    const route=wan?.route?.find(r=>r.target==='0.0.0.0'&&+r.mask===0&&(!r.table||r.table==='main'||+r.table===254));
    const dns=Array.isArray(wan?.['dns-server'])?wan['dns-server']:[];
    const v6=[wan,...interfaces.filter(x=>['wan6','wan_6'].includes(x.interface))].flatMap(x=>x?.['ipv6-address']||[]);
    const display=(arr)=>arr.filter(Boolean).join(' · ')||'—';
    const name=wan?.l3_device||s.device;
    const active=wan?.proto||s.proto;
    $('net-summary').innerHTML=statusCard('globe',wan?.pending?'WAN reconnecting':up?'WAN link up':up===false?'WAN link down':'WAN unavailable',
      addr?.address||'No IPv4 address',display([active.toUpperCase(),name]),
      stat('Gateway',route?.nexthop)+stat('Default route',wan?route?'Present':'None':'—')+stat('Uptime',time(wan?.uptime)),up);
    const v4=dns.filter(x=>typeof x==='string'&&!x.includes(':'));
    $('resolver-list').innerHTML=v4.length?v4.map(x=>`<strong>${h(x)}</strong>`).join(''):'<span class="network-caption">No IPv4 DNS servers reported</span>';
    $('link-facts').innerHTML=facts([['Interface',wan?.interface],['Device',name],['Connection type',protocol[active]||active],
      ['IPv4 address',addr?addr.address+'/'+addr.mask:null],['IPv6 addresses',v6.map(a=>a.address+'/'+a.mask).join('\n')||null],
      ['DHCP server',wan?.data?.dhcpserver],['Assigned lease',time(wan?.data?.leasetime)],['DNS',dns.join('\n')||null],
      ['Route metric',wan?.metric]])+hint('Link status comes from the WAN interface. OpenWrt has not tested public internet access.');
  }
  function warning(s,d){
    if(d.dnsMode==='custom'&&!$('dns1').value.trim())throw new Error('Enter a primary IPv4 DNS server.');
    if(d.proto==='static'&&d.dnsMode!=='custom')return 'The WAN will use a static address without DNS servers. Name resolution may stop working.';
    if(s.proto==='pppoe'&&d.proto!=='pppoe')return 'Leaving PPPoE removes its saved login details. You may need them to reconnect.';
    return 'Your WAN connection may briefly go offline.';
  }
  mount({editor,more,bind,draft,signature,live,warning});
})();
