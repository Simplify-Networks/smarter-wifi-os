'use strict';
// Rules consume projected measurements only. Chat replies never echo device names,
// IP addresses, SSIDs, credentials, or free text supplied by a client.
const ClaudiaAnswers = (() => {
  const prompts={
    admin:'How do I change my admin password?',restart:'How do I restart the router?',
    reset:'What does a factory reset erase?',reconnect:'How do I reconnect the internet?',
    clock:'How do I sync the router clock?',host:'How do I run a DNS lookup?',logs:'How do I copy filtered logs?',
    status:'Is my WAN link up?', slow:'Why is my connection slow?', signal:'How strong is my Wi-Fi signal?',
    devices:'Who’s connected?', access:'Which devices are paused?', top:'Who’s using the most data?',
    wifi:'How do I rename my Wi-Fi?', bands:'Which Wi-Fi band should I use?',
    password:'How do I change my Wi-Fi password?', guest:'How do I set up guest Wi-Fi?',
    usage:'How much data have I used?', traffic:'What’s my download rate?',
    upload:'How fast is my upload?', qos:'How do I limit bandwidth?',
    setup:'How do I set up Smarter WiFi?', diagnostics:'How do I check my connection?',
    uptime:'How long has my router been running?', memory:'How much memory is in use?',
    mobile:'What is my mobile signal?', mesh:'How is my mesh network?', load:'What is the router load?'
  };
  const tabs={admin:'account',restart:'maintenance',reset:'maintenance',clock:'general',host:'diagnostics'};
  const tabLabels={account:'Account',maintenance:'Maintenance',general:'General',diagnostics:'Diagnostics'};
  function actionFor(topic,route){
    if(!route)return null;
    const tab=route==='system'&&tabs[topic];
    return tab?{route,tab,label:'Open '+tabLabels[tab]}:{route,label:labels[route]};
  }
  const labels={logs:'System log',dashboard:'Dashboard',internet:'Open Internet',mobile:'Mobile network',mesh:'Mesh Wi-Fi',devices:'View devices',
    wifi:'Wi-Fi settings',guest:'Guest Wi-Fi',access:'Access control',
    diagnostics:'Open diagnostics',traffic:'Traffic monitor',system:'System settings',qos:'Quality of service'};
  const missing='—';
  function units(n,base,labels) {
    if(!Number.isFinite(n)||n<0)return missing;
    const scale=Math.min(labels.length-1,Math.floor(Math.log(Math.max(n,1))/Math.log(base)));
    return Number((n/base**scale).toFixed(scale?1:0))+' '+labels[scale];
  }
  const bytes=n=>units(n,1024,['B','KiB','MiB','GiB','TiB','PiB']);
  const rate=n=>units(n,1000,['bps','Kbps','Mbps','Gbps','Tbps']);
  function duration(n) {
    if(!Number.isFinite(n)||n<0)return missing;
    const d=Math.floor(n/86400),h=Math.floor(n/3600)%24,m=Math.floor(n/60)%60;
    return d?d+'d '+h+'h':h?h+'h '+m+'m':m+'m '+Math.floor(n%60)+'s';
  }
  function snapshot(router,wan,point,inventory) {
    const {memory,load,uptime,warnings}=router;
    const active=router.wifi.filter(w=>w.up===true);
    const wifiKnown=!warnings.some(w=>w==='iwinfo.devices'||w==='iwinfo.info'||w==='network.device.status');
    const bands=[...new Set(active.map(w=>w.band).filter(Boolean))];
    const rows=(inventory?.devices||[]).map(d=>({
      name:d.name || d.mac || 'Unnamed device', mac:d.mac, ip:d.ip, status:d.status,
      signal:d.signal, band:d.band, connected:duration(d.connectedSeconds),
      download:bytes(d.txBytes), upload:bytes(d.rxBytes)
    }));
    const wifi=rows.filter(d=>d.status==='associated'), lan=rows.filter(d=>d.status==='reachable');
    const signals=wifi.map(d=>d.signal).filter(n=>Number.isFinite(n)&&n<0&&n>=-127);
    const weak=signals.length?Math.min(...signals):null;
    const total=inventory?wifi.length+lan.length:null;
    const up=wan?.up, route=wan?(wan.default4||wan.default6?'Present':'Absent'):missing;
    const link=up===true?'Up':up===false?'Down':!wan&&!warnings.includes('network.interface.dump')?'No WAN':'Unknown';
    return {link,route,up,devices:rows,total,wireless:wifi.length,lan:lan.length,limited:!!inventory?.warnings.length,
      signal:weak==null?missing:weak+' dBm', weak:weak!=null&&weak< -70,
      wifiKnown,bands,aps:active.length,uptime:duration(uptime),
      memory:memory.total>0&&Number.isFinite(memory.used)?Math.round(memory.used*100/memory.total)+'%':missing,
      load:Number.isFinite(load[0])?load[0].toFixed(2):missing,
      down:rate(point?.rx),upload:rate(point?.tx),rx:bytes(wan?.rxBytes),tx:bytes(wan?.txBytes),
      usage:Number.isSafeInteger(wan?.rxBytes)&&Number.isSafeInteger(wan?.txBytes)?bytes(wan.rxBytes+wan.txBytes):missing};
  }
  function tiles(tab,s){
    const tile=(label,value,hint,topic,tone='')=>({label,value:String(value??missing),hint,question:prompts[topic],tone});
    if(tab==='usage')return [
      tile('WAN traffic',s.usage,'Interface total','usage'),
      tile('Download',s.down,s.down===missing?'No sample yet':'Current rate','traffic'),
      tile('Upload',s.upload,s.upload===missing?'No sample yet':'Current rate','upload'),
      tile('Received',s.rx,'WAN counter','usage'),
      tile('Sent',s.tx,'WAN counter','usage'),
      tile('System load',s.load,'1-minute average','load')
    ];
    return [
      tile('WAN link',s.link,s.route===missing?'No route data':'Route '+s.route.toLowerCase(),'status',s.up&&s.route==='Present'?'good':'warn'),
      tile('Wi-Fi signal',s.signal,s.signal===missing?'No reading':'Weakest client','signal',s.weak?'warn':s.signal===missing?'':'good'),
      tile('Devices',s.total,s.total==null?'Unavailable':s.limited?'Partial count':s.wireless+' Wi-Fi · '+s.lan+' LAN','devices'),
      tile('Wi-Fi bands',s.bands.length|| (s.wifiKnown&&!s.aps?0:missing),s.bands.join(', ')||(s.wifiKnown&&!s.aps?'No active AP':'Unavailable'),'bands'),
      tile('Memory',s.memory,'In use','memory'),
      tile('Uptime',s.uptime,'Since restart','uptime')
    ];
  }
  function topicFor(question,previous){
    const q=String(question||'').slice(0,600).toLowerCase().replace(/[’']/g,'').replace(/wi[\s‐‑–-]*fi/g,'wifi').replace(/[^a-z0-9]+/g,' ').trim();
    const last=Object.hasOwn(prompts,previous)?previous:'';
    if(/^(yes|ok|sure|tell me more|why|how|what next|what else|more|help me|how do i fix (it|that)|what should i do)( please)?$/.test(q)){
      return ({status:'diagnostics',slow:'signal',signal:'diagnostics',devices:'top',top:'access',access:'devices',
        admin:'admin',restart:'uptime',reset:'restart',clock:'logs',logs:'host',host:'diagnostics',reconnect:'status',
        wifi:'password',password:'wifi',bands:'wifi',guest:'setup',setup:'bands',usage:'top',
        traffic:'upload',upload:'traffic',qos:'traffic',diagnostics:'status',uptime:'status'})[last]||'help';
    }
    if(/\bsmarter *wifi\b(?! os\b)/.test(q))return 'setup';
    // Identify the sign-in account before falling through to wireless passphrases.
    const account=/\b(admin|administrator|root|luci|openwrt|login|log in|sign in|signin)\b/.test(q);
    if((account||/\b(router|routers|account)\b/.test(q)&&!/\b(wifi|guest|ssid|hosting)\b/.test(q))&&
        /\b(passwords?|passphrase|credentials?|username|user name|passcode)\b/.test(q))return 'admin';
    if(/\b(factory (reset|settings|defaults)|reset to defaults|hard reset|erase all settings)\b/.test(q))return 'reset';
    if(/\b(uptime|since (the )?(last )?(boot|restart|reboot)|how long.*(running|up))\b/.test(q))return 'uptime';
    if(/\b(reconnect|reconnecting|restart (my |the )?(wan|internet|connection))\b/.test(q))return 'reconnect';
    if(/\b(restart|reboot|power cycle|soft reset)\b/.test(q))return 'restart';
    if(/\b(logs|system log|event log|log entries|log messages)\b/.test(q))return 'logs';
    if(/\b(ntp|time zone|timezone|clock|device time|browser time|router time|time sync|sync.*time)\b/.test(q))return 'clock';
    if(/\b(ping|traceroute|tracert|trace route|nslookup|dns (lookup|resolution|query)|look up dns|host diagnostics)\b/.test(q))return 'host';
    if(/\b(memory|ram)\b/.test(q))return "memory";
    if(/\b(load|cpu)\b/.test(q))return "load";
    if(/\b(mesh|backhaul)\b/.test(q))return "mesh";
    if(/\b(mobile|cellular|modem|sim|5g|4g|lte|rsrp)\b/.test(q))return "mobile";
    if(/\bwan link\b/.test(q))return "status";
    if(/\b(guest|guests|visitors?|visitor network)\b/.test(q))return 'guest';
    if(/\b(password|passwords|passphrase|credentials|wifi key)\b/.test(q))return 'password';
    if(/\b(rename|ssid|wifi name|network name|name my wifi|name of my wifi)\b/.test(q))return 'wifi';
    if(/\b(paused?|pausing|resume|block|unblock|restrict|bedtime|schedule|parental|access control|kick)\b/.test(q))return 'access';
    if(/\b(qos|quality of service|limit bandwidth|bandwidth limit|speed limit|prioriti[sz]e)\b/.test(q))return 'qos';
    if(/\b(uses? the most|using the most|most (data|bandwidth|traffic)|busiest|top (user|device|download)|hogging)\b/.test(q))return 'top';
    if(/\b(slow|slower|slowest|buffering|lag|laggy|unstable|keeps dropping|dropping out|speed up|low speed)\b/.test(q))return 'slow';
    if(/\b(diagnos\w*|troubleshoot\w*|run checks?|test connection|check my connection|connection check|ping|dns)\b/.test(q))return 'diagnostics';
    if(/\b(devices?|clients?|whos connected|who is connected|who else|who is on|whos on|how many connected)\b/.test(q))return 'devices';
    if(/\b(uptime|since (boot|restart)|how long.*(running|up|router))\b/.test(q))return 'uptime';
    if(/\b(2 4|5 ghz|5ghz|bands?|channel|frequency)\b/.test(q))return 'bands';
    if(/\b(signal|rsrp|weak|coverage|mesh|reception|dbm)\b/.test(q))return 'signal';
    if(/\b(upload|uploading|upstream)\b/.test(q))return 'upload';
    if(/\b(data used|data usage|usage|how much data|month|monthly|gb|data cap)\b/.test(q))return 'usage';
    if(/\b(traffic|speed|download|downloading|bandwidth|mbps|how fast)\b/.test(q))return 'traffic';
    if(/\b(online|offline|connected|connection|status|internet|sim|5g|4g|lte|fibre|fiber|disconnected|outage|no service)\b/.test(q))return 'status';
    if(/\bwifi\b/.test(q))return 'bands';
    return 'help';
  }

  function answer(question,previous,s) {
    const topic=topicFor(question,previous);
    function reply(text,route,findings,next) {
      return {topic,text,findings,action:actionFor(topic,route),
        suggestions:next.map(k=>prompts[k])};
    }
    const linkFacts=['WAN link · '+s.link,'Default route · '+s.route];
    const rates=['Download · '+s.down,'Upload · '+s.upload];
    const devices=['Confirmed devices · '+(s.total??missing),'Wi-Fi signal · '+s.signal];
    const wifiFacts=['Access points · '+(s.wifiKnown?s.aps:missing),'Reported bands · '+(s.bands.join(', ')||missing)];
    const system=['Uptime · '+s.uptime,'Memory · '+s.memory];
    const wan=s.up===true?'Your WAN link is [[good: up]]. '+(s.route==='Present'?'The router has a default route. Public internet access is untested.':'No default route was reported.'):
      s.up===false?'Your WAN link is [[warning: down]]. Check the uplink and connection settings.':
      'I can’t confirm an active WAN link from these readings.';
    switch(topic) {
      case 'admin':
        return reply('Keep passwords out of chat. The administrator password protects router sign-in. Your Wi-Fi password is separate. Open **System settings → Account** and choose **Change password**. The OpenWrt administrator name is fixed.',
          'system',system,['password','restart','clock']);
      case 'restart':
        return reply('Save any edits first. Open **System settings → Maintenance** and choose **Restart router**. Confirm when everyone can go offline briefly. Saved settings stay in place.',
          'system',system,['reconnect','uptime','reset']);
      case 'reset':
        return reply('A factory reset erases custom settings, including network names and passwords. Back up your configuration first. Check **System settings → Maintenance** for reset support on this router. A restart keeps your settings.',
          'system',system,['restart','admin','logs']);
      case 'reconnect':
        return reply('Reconnecting the WAN briefly interrupts internet access while the router keeps running. Check **Internet** and use **Advanced interfaces** to manage the WAN connection. Avoid disconnecting a remote management link.',
          'internet',linkFacts,['restart','diagnostics','status']);
      case 'clock':
        return reply('Check the time zone under **System settings → General**. Verify your device clock, then choose **Use device time** for a one-time sync. Automatic NTP sync keeps time updated. Clock changes affect logs and schedules.',
          'system',system,['logs','uptime','diagnostics']);
      case 'host':
        return reply('Open **System settings → Diagnostics**, choose Ping, Traceroute or DNS lookup, and enter the host there. Run the test to see the result. Chat hasn’t sent any network requests to that host.',
          'system',linkFacts,['diagnostics','logs','reconnect']);
      case 'logs':
        return reply('In **System log**, filter by service, severity or search text. **Copy filtered logs** copies all matching events across pages. Review the text for private information before sharing.',
          'logs',system,['clock','host','diagnostics']);
      case 'status':
        return reply(wan,'internet',linkFacts,['diagnostics','slow','devices']);
      case 'slow':
        return reply(wan+'\n\n'+(s.weak?'At least one Wi-Fi client has a weak signal. ':'')+
          'Compare performance near the router and over Ethernet. Check Traffic monitor while the slowdown is happening.',
          'traffic',rates,['signal','diagnostics','qos']);
      case 'signal':
        return reply((s.signal===missing?'No Wi-Fi client signal reading is available.':'The weakest Wi-Fi client signal is [['+(s.weak?'warning':'info')+': '+s.signal+']]. A value closer to zero is stronger.')+
          ' Check the individual device reading as you move closer to the router.','devices',devices,['bands','mobile','slow']);
      case 'devices':
        return reply(s.total==null?'Device inventory is unavailable for this session.':
          'The router reports **'+s.wireless+'** associated Wi-Fi clients and **'+s.lan+'** other recently reachable LAN devices. '+
          (s.limited?'Some readings are unavailable. ':'')+'Cached addresses and leases alone don’t prove a device is connected.',
          'devices',devices,['signal','access','top']);
      case 'access':
        return reply('A connected device may still have internet access paused. Review the rules and schedules in **Access control**. This chat doesn’t read firewall rules or change restrictions.',
          'access',devices,['devices','guest','qos']);
      case 'top':
        return reply('WAN counters combine traffic from every device. I can’t rank clients by internet usage. Individual Wi-Fi connection counters may also include local transfers.',
          'devices',rates,['traffic','usage','qos']);
      case 'wifi':case 'password':
        return reply((topic==='password'?'Keep passwords out of chat. Enter a new passphrase in the **New Wi-Fi password** field in Wi-Fi settings.':
          'In **Wi-Fi settings**, select the access point and edit its network name.')+
          '\n\nChoose **Review changes** before applying. Reconnect and confirm before the rollback timer expires.',
          'wifi',wifiFacts,[topic==='wifi'?'password':'admin','guest','setup']);
      case 'bands':
        return reply((s.bands.length?'Active bands reported by the router include **'+s.bands.join(', ')+'**.':'No active band information is available.')+
          ' When supported, try 5 GHz for nearby devices or 2.4 GHz for longer reach.','wifi',wifiFacts,['signal','wifi','devices']);
      case 'usage':
        return reply((s.usage===missing?'A WAN counter is unavailable.':'The WAN interface has counted [[info: '+s.usage+']] in both directions.')+
          ' Counters can reset when the interface or router restarts. Check your provider for monthly usage.',
          'traffic',['Received · '+s.rx,'Sent · '+s.tx],['traffic','upload','top']);
      case 'traffic':case 'upload':{
        const value=topic==='upload'?s.upload:s.down;
        return reply(value===missing?'The router needs two valid WAN counter readings to calculate the rate. Check the link and ask again after the next update.':
          'The current '+(topic==='upload'?'upload':'download')+' rate is [[info: '+value+']]. This measures traffic in use. A speed test measures available capacity.',
          'traffic',rates,['usage',topic==='upload'?'traffic':'upload','slow']);
      }
      case 'qos':
        return reply('Open **Quality of service** to check whether shaping is active. To reduce lag, start with limits slightly below your measured line speeds. Review changes before applying.',
          'qos',rates,['traffic','upload','slow']);
      case 'guest':
        return reply('Use **Guest Wi-Fi** to check the guest network. On supported configurations, set up the isolated network first, then review and enable broadcasting separately.',
          'guest',wifiFacts,['setup','devices','password']);
      case 'setup':
        return reply('In the sidebar under **Smarter WiFi**, choose **Your Smarter WiFi** below **Ask Claudia**. Sign in and select **Create Smarter WiFi**, then choose the bands and network names. Review the new credentials in **Wi-Fi settings**. Only **Save & Apply** changes your network.',
          null,wifiFacts,['bands','wifi','guest']);
      case 'diagnostics':
        return reply(wan+'\n\nIn **Diagnostics**, choose **Run checks** to inspect local services and the gateway. I haven’t run any network tests.',
          'diagnostics',linkFacts,['host','logs','restart']);
      case 'uptime':
        return reply(s.uptime===missing?'No router uptime was reported.':'Your router has been running for **'+s.uptime+'** since restart. The WAN link can reconnect independently.',
          'dashboard',system,['status','diagnostics','usage']);
      case 'memory':case 'load':
        return reply(topic==='memory'?(s.memory===missing?'No memory reading is available.':'Memory use is **'+s.memory+'**. Check the dashboard for trends when performance changes.'):
          (s.load===missing?'No system load reading is available.':'The one-minute load average is **'+s.load+'**. Compare it with the 5- and 15-minute readings on the dashboard.'),
          'dashboard',system,['uptime','slow',topic==='memory'?'load':'memory']);
      case 'mobile':case 'mesh':
        return reply(topic==='mobile'?'Wi-Fi client signals do not measure cellular reception. Check **Mobile network** for modem availability.':
          'A Wi-Fi access point alone doesn’t establish mesh connectivity. Check **Mesh Wi-Fi** for links and support.',
          topic,linkFacts,['status','signal','bands']);
      default:
        return reply('I use local rules to explain router readings. I can help with Wi-Fi, WAN traffic and devices. No questions leave this browser, and chat cannot apply changes.',
          null,linkFacts,['status','slow','wifi']);
    }
  }
  return {snapshot,answer,tiles};
})();
