'use strict';
'require baseclass';

// Project the UCI configuration onto a small read model. Never expose whole
// sections, comments, script paths or unrecognised fields to the view.
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,256) : '';
const words = value => (Array.isArray(value) ? value : [value]).flatMap(v=>clean(v).split(/\s+/)).filter(Boolean);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_]+$/.test(id) && !['constructor','__proto__','prototype'].includes(id);
const unknown = 'Use LuCI Firewall to review this configuration before making changes.';
const deny = ['REJECT','DROP'];
const policy = (v,fallback) => v === undefined ? fallback : clean(v).toUpperCase();
const tri = (v,fallback) => v === undefined ? fallback :
  ['1','true','on','yes'].includes(v) ? true : ['0','false','off','no'].includes(v) ? false : null;
const enabled = s => tri(s.enabled,true) === true;
const single = (v,want) => v === want || (Array.isArray(v) && v.length === 1 && v[0] === want);
const standardKeys = (s,keys) => Object.keys(s).every(k => k.startsWith('.') || keys.includes(k));

function exactPing(s) {
  return s.name === 'Allow-Ping' && s.src === 'wan' && s.family === 'ipv4' &&
    single(s.proto,'icmp') && single(s.icmp_type,'echo-request') &&
    s.target === 'ACCEPT' && tri(s.enabled,true) !== null &&
    standardKeys(s,['name','src','family','proto','icmp_type','target','enabled']);
}

function parse(values) {
  const output = {
    supported:false,reason:unknown,revision:null,syn:false,invalid:false,ping:null,
    wanInput:'UNKNOWN',wanEditable:false,defaults:{input:'DROP',output:'DROP',forward:'DROP'},
    zones:[],rules:[],redirectCount:0,defaultsId:null,synKey:null,wanId:null,pingId:null
  };
  if (!object(values?.firewall)) return output;
  const sections = Object.entries(values.firewall);
  if (sections.some(([id,s]) => !validId(id) || !object(s) || typeof s['.type'] !== 'string' ||
      (s['.name'] !== undefined && s['.name'] !== id))) return output;
  const byType = type => sections.filter(([,s])=>s['.type']===type);
  const defs = byType('defaults');
  if (defs.length !== 1) return output;
  const [defaultsId,d] = defs[0];
  const synKey = d.synflood_protect !== undefined ? 'synflood_protect' :
    d.syn_flood !== undefined ? 'syn_flood' : 'synflood_protect';
  const syn = tri(d[synKey],false), invalid = tri(d.drop_invalid,false);
  if (syn == null || invalid == null || tri(d.syn_flood,false) === null) return output;
  for (const key of ['input','output','forward']) {
    const p = policy(d[key],'DROP');
    if (!['ACCEPT',...deny].includes(p)) return output;
    output.defaults[key] = p;
  }
  Object.assign(output,{syn,invalid,defaultsId,synKey});
  const forwards = byType('forwarding').map(([,s])=>s).filter(enabled);
  const zones = byType('zone');
  output.zones = zones.map(([id,s]) => ({
    id, name:clean(s.name), networks:words(s.network), enabled:enabled(s),
    input:policy(s.input,output.defaults.input), output:policy(s.output,output.defaults.output),
    forward:policy(s.forward,output.defaults.forward), masq:tri(s.masq,false)===true,
    to:[...new Set(forwards.filter(f=>f.src===s.name).map(f=>clean(f.dest)).filter(Boolean))]
  }));
  const rules = byType('rule');
  output.rules = rules.map(([id,r]) => ({
    id, name:clean(r.name)||id, src:clean(r.src)||null, dest:clean(r.dest)||null,
    proto:words(r.proto).join(', ')||'tcp, udp', ports:words(r.dest_port).join(', '),
    family:clean(r.family)||'any', target:clean(r.target).toUpperCase()||'UNSPECIFIED',
    enabled:enabled(r), icmp:words(r.icmp_type).join(', ')
  }));
  output.redirectCount=byType('redirect').length;

  const wans=zones.filter(([,s])=>s.name==='wan');
  if (wans.length===1) {
    const [id,wan]=wans[0], networks=words(wan.network);
    output.wanInput=policy(wan.input,output.defaults.input);
    output.wanId=id;
    // Do not convert an inherited policy to an explicit override. A WAN
    // profile shared with LAN, a VPN or a device selector stays read-only.
    const standard = enabled(wan) && networks.includes('wan') &&
      networks.every(n=>n==='wan'||n==='wan6') &&
      !output.zones.some(z=>z.id!==id && z.networks.some(n=>networks.includes(n))) &&
      standardKeys(wan,['name','enabled','network','input','output','forward','masq','mtu_fix']) &&
      deny.includes(wan.input) && deny.includes(policy(wan.forward,output.defaults.forward)) &&
      policy(wan.output,output.defaults.output)==='ACCEPT';
    output.wanEditable=standard;
    const pings=rules.filter(([,s])=>s.name==='Allow-Ping');
    if (standard && pings.length===1 && exactPing(pings[0][1])) {
      output.pingId=pings[0][0];
      output.ping=enabled(pings[0][1]);
    }
  }
  output.supported=true;
  output.reason='';
  // Keep the explicit/implicit distinction in the comparison baseline.
  output.revision=JSON.stringify([output,d.synflood_protect??null,d.syn_flood??null,
    d.drop_invalid??null,output.pingId ? values.firewall[output.pingId].enabled??null : null]);
  return output;
}

function plan(snapshot,draft) {
  if (!snapshot?.supported || !object(draft) || !validId(snapshot.defaultsId) ||
      !['syn_flood','synflood_protect'].includes(snapshot.synKey)) throw new Error(unknown);
  if (Object.keys(draft).some(key=>!['syn','invalid','ping','wanInput'].includes(key)))
    throw new Error('Only the displayed firewall controls can be changed.');
  const rows=[],writes=[],options={};
  const write=(id,values)=>{
    if (!validId(id)) throw new Error(unknown);
    writes.push({config:'firewall',id,values});
  };
  const state = val=>val?'On':'Off';
  for (const [key,label] of [['syn','SYN flood protection'],['invalid','Drop invalid packets'],['ping','Allow IPv4 ping from WAN']]) {
    if (!Object.hasOwn(draft,key) || draft[key]===snapshot[key]) continue;
    if (typeof draft[key]!=='boolean' || typeof snapshot[key]!=='boolean') throw new Error(unknown);
    const value=draft[key]?'1':'0';
    if (key==='ping') {
      if (!snapshot.wanEditable || !validId(snapshot.pingId)) throw new Error(unknown);
      write(snapshot.pingId,{enabled:value});
    } else options[key==='syn'?snapshot.synKey:'drop_invalid']=value;
    rows.push({label,before:state(snapshot[key]),after:state(draft[key])});
  }
  if (Object.keys(options).length) writes.unshift({config:'firewall',id:snapshot.defaultsId,values:options});
  if (Object.hasOwn(draft,'wanInput') && draft.wanInput!==snapshot.wanInput) {
    if (!snapshot.wanEditable || !deny.includes(snapshot.wanInput) || !deny.includes(draft.wanInput))
      throw new Error('Choose Reject or Drop on a standard WAN zone.');
    write(snapshot.wanId,{input:draft.wanInput});
    rows.push({label:'WAN input policy',before:snapshot.wanInput,after:draft.wanInput});
  }
  return {rows,writes};
}
return baseclass.extend({parse,plan});
