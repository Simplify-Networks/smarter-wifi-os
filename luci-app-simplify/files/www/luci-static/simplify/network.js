'use strict';
(() => {
  const {$,h,icon,link}=SW;
  const {mount,field,select,check,hint,header,statusCard,stat,time,adminLink}=NetSettings;
  const decimal='inputmode="decimal" maxlength="15"';
  function ipInt(ip){
    if(!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)||ip.split('.').some(n=>+n>255))return NaN;
    return ip.split('.').reduce((n,p)=>256*n+Number(p),0);
  }
  function editor(s){
    const lease=/^(\d+)([smhd]?)$/.exec(s.lease);
    return `<section class="card network-card">${header('router','Local network (LAN)')}
      ${field('lan-ip','Router address',s.ip,'IPv4 address',decimal)}
      ${field('mask','Subnet mask',s.mask,'Dotted netmask',decimal)}
      <div class="ns-well" id="subnet-preview" role="status"></div>
      <p class="ns-note">${icon('info',17)}<span>Changing the router address can interrupt access to this page.</span></p>
    </section>
    <section class="card network-card">${header('network','DHCP server')}
      ${check('dhcp-on','Assign IPv4 addresses',s.enabled)}
      <div id="pool" class="ns-fields"><div class="ns-pair">
        ${field('pool-start','Start address',s.start,'IPv4 address',decimal)}
        ${field('pool-end','End address',s.end,'IPv4 address',decimal)}
      </div>
      <div id="pool-size" class="network-caption" role="status"></div>
      <div class="ns-pair ns-duration">
        ${field('duration','Lease time',lease?lease[1]:'12','','inputmode="numeric" maxlength="8"')}
        ${select('unit','Unit',[['m','Minutes'],['h','Hours'],['d','Days'],['s','Seconds'],['infinite','Unlimited']],lease?lease[2]||'s':'infinite')}
      </div>
      ${hint('Lease time also applies to other lease services sharing this LAN configuration.')}
      </div>
      <p id="off-msg" class="inset-info" hidden>Devices will need a manual IPv4 address or a different DHCP server. IPv6 settings stay unchanged.</p>
    </section>`;
  }
  const table=(rows,empty)=>rows.length?`<div class="ns-list">${rows.map(row=>`<div class="ns-entry"><span class="row"><span class="network-glyph">${icon('monitor-smartphone',18)}</span>
      <span class="ns-person"><strong>${h(row.name||'Unnamed device')}</strong><small>${h(row.mac)}</small></span></span>
      <span class="ns-ip">${h(row.ip)}</span><span class="ns-expiry">${h(row.time)}</span></div>`).join('')}</div>`:hint(empty);
  function more(s){
    const reserved=s.reservations.filter(r=>ipInt(r.ip)>ipInt(s.network)&&ipInt(r.ip)<ipInt(s.broadcast));
    return `<section class="card ns-leases"><header class="spread">${header('monitor-smartphone','DHCP leases')}${link('devices','Connected devices')}</header>
      <div id="lease-list"></div></section>
      <details class="card ns-details"><summary><span class="row">${icon('lock-keyhole')}Reserved addresses<span class="pill">${reserved.length}</span></span>${icon('chevron-down',17)}</summary>
      ${table(reserved.map(r=>({...r,time:'Reserved'})),'No static IPv4 leases are configured for this subnet.')}
      <div class="ns-footlink">${adminLink('DHCP and DNS','Manage reservations in LuCI')}</div></details>`;
  }
  let source;
  function draft(){
    const s=$('unit').value;
    let lease=s==='infinite'?'infinite':$('duration').value.trim()+s;
    if(lease===source.lease+'s'&&/^\d+$/.test(source.lease))lease=source.lease;
    return {ip:$('lan-ip').value.trim(),mask:$('mask').value.trim(),enabled:$('dhcp-on').checked,
      start:$('pool-start').value.trim(),end:$('pool-end').value.trim(),lease};
  }
  function bind(s,planner){
    source=s;
    let autoStart=s.start,autoEnd=s.end;
    function preview(){
      const d=draft();
      const name=$('subnet-preview');
      try{
        const next=planner.preview(s,d);
        if(d.start===autoStart&&d.end===autoEnd){
          $('pool-start').value=autoStart=next.start;
          $('pool-end').value=autoEnd=next.end;
        }
        name.innerHTML=`<div class="spread"><span class="network-caption">Subnet</span><strong>${h(next.network)}/${next.prefix}</strong></div>
          <div class="spread"><span class="network-caption">Broadcast</span><strong>${h(next.broadcast)}</strong></div>`;
      }catch(e){name.innerHTML=`<span class="warning">${h(e.message)}</span>`}
      poolSize();
    }
    function poolSize(){
      const d=draft(),count=ipInt(d.end)-ipInt(d.start)+1;
      $('pool-size').textContent=count>0?count.toLocaleString()+' '+(count===1?'address':'addresses')+' in this pool':'Check the address range.';
    }
    function toggle(){
      const enabled=$('dhcp-on').checked;
      $('off-msg').hidden=enabled;
      $('pool').hidden=!enabled;
      $('duration').disabled=$('unit').value==='infinite';
      if(!enabled){
        // Hidden fields must not silently apply an earlier custom draft.
        const match=/^(\d+)([smhd]?)$/.exec(s.lease);
        $('duration').value=match?match[1]:'12';$('unit').value=match?match[2]||'s':'infinite';
        $('pool-start').value=autoStart;
        $('pool-end').value=autoEnd;
      }
      poolSize();
    }
    for(const key of ['lan-ip','mask'])$(key).oninput=preview;
    for(const key of ['pool-start','pool-end'])$(key).oninput=poolSize;
    $('dhcp-on').onchange=toggle;
    $('unit').onchange=toggle;
    toggle();preview();
  }
  function live(s,{link:lan,leases}){
    const addr=lan?.['ipv4-address']?.[0];
    const rows=(leases||[]).filter(x=>x&&(!x.interface||x.interface==='lan'||x.interface===lan?.device)&&
      ipInt(x.ipaddr)>ipInt(s.network)&&ipInt(x.ipaddr)<ipInt(s.broadcast)&&x.expires!==0);
    const up=lan?.up??null;
    $('net-summary').innerHTML=statusCard('router',up?'LAN link up':up===false?'LAN link down':'LAN unavailable',
      addr?.address||s.ip,[lan?.l3_device||lan?.device,s.network+'/'+s.prefix].filter(Boolean).join(' · '),
      stat('DHCPv4',s.enabled?'Enabled':'Disabled')+stat('Pool size',s.enabled?String(ipInt(s.end)-ipInt(s.start)+1):'—')+
      stat('IPv4 leases',leases?String(rows.length):'—'),up);
    $('lease-list').innerHTML=leases?table(rows.map(x=>({name:x.hostname==='*'?null:x.hostname,mac:x.macaddr,ip:x.ipaddr,
      time:x.expires===false?'Unlimited':Number.isFinite(x.expires)?time(x.expires)+' left':'Expiry unknown'})),
      'No active IPv4 leases on this LAN.'):hint('Lease readings are unavailable.');
  }
  function warning(s,d){
    if(s.ip!==d.ip)return 'The router address will change to '+d.ip+'. This session needs an independent path to the router. If this address is used for management, expect to lose access and wait for rollback.';
    if(s.mask!==d.mask)return 'This changes the LAN subnet. Devices may need to renew their leases.';
    if(s.enabled&&!d.enabled)return 'Devices will need another DHCP server or a manual IPv4 address.';
    return 'Clients may keep their current addresses until they renew their leases.';
  }
  mount({editor,more,bind,draft,signature:()=>JSON.stringify(draft()),live,warning});
})();
