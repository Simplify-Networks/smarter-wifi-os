'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const src=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../files/www/luci-static/resources/simplify/monitor.js'),'utf8');
const {traffic,inbox}=new Function('baseclass',src)({extend:methods=>methods});
const sample=(sec=0,extra={})=>({
  timestamp:sec*1000,uptime:300+sec,warnings:[],
  memory:{total:1000,available:600},wifi:[{up:true,clientCount:1,ssid:'private'}],
  wan:[{name:'wan',proto:'dhcp',up:true,device:'eth1',uptime:200+sec,default4:true,rxBytes:1000+sec*100,txBytes:2000+sec*25,ipv4:['private']}],
  leases:[{name:'private'}],...extra
});
test('interval deltas give true bit rates and time-weighted averages over a clipped window',()=>{
  const meter=traffic(5000);
  const first=meter.sample(sample())[0];
  assert.equal(meter.windowStats(first,60).rx.rate,null);
  const second=meter.sample(sample(5))[0];
  const view=meter.windowStats(second,60);
  assert.deepEqual(view.rx,{rate:800,mean:800,peak:800});
  assert.deepEqual(view.tx,{rate:200,mean:200,peak:200});
  const third=sample(15);
  third.wan[0].rxBytes=1500;
  const stats=meter.windowStats(meter.sample(third)[0],12);
  assert.equal(stats.elapsed,12000);assert.equal(stats.rx.rate,0);assert.equal(stats.rx.peak,800);
  assert.ok(Math.abs(stats.rx.mean-800/6)<1e-6);
});
test('reboot, changed device, down link, decreasing or missing counters, gaps and clock changes restart the graph',()=>{
  for(const mutate of [
    s=>s.uptime=5,s=>s.wan[0].uptime=1,s=>s.wan[0].device='eth9',s=>s.wan[0].up=false,
    s=>s.wan[0].rxBytes=1,s=>s.wan[0].txBytes=null,s=>s.timestamp=999999,s=>s.timestamp=5000,
    s=>s.timestamp=3000,s=>s.wan[0].rxBytes=Number.MAX_SAFE_INTEGER+5
  ]){
    const m=traffic(5000);
    m.sample(sample());m.sample(sample(5));
    const after=sample(10);mutate(after);
    assert.deepEqual(m.sample(after)[0].points,[]);
  }
});
test('shared WAN devices are shown separately without summing counters or retaining private adapter fields',()=>{
  const m=traffic(5000);
  const multi=t=>{const s=sample(t);s.wan.push({...s.wan[0],name:'wan6'});return s};
  m.sample(multi(0));
  const data=multi(5);data.wan.reverse();
  const result=m.sample(data);
  assert.deepEqual(result.map(v=>v.points[0].rx),[800,800]);
  assert.doesNotMatch(JSON.stringify(result),/private/);
  m.clear();assert.deepEqual(m.sample(sample(10))[0].points,[]);
});
test('sampling history is bounded by time and count even during repeated manual refreshes',()=>{
  const m=traffic(5000);
  for(let i=0;i<400;i++)m.sample(sample(i));
  const points=m.sample(sample(400))[0].points;
  assert.ok(points.length<=360);
  const slow=traffic(5000);
  for(let i=0;i<400;i++)slow.sample(sample(i*5));
  assert.equal(slow.windowStats(slow.sample(sample(2000))[0],900).elapsed,900000);
});
test('live notification conditions do not duplicate on refresh, and read state is independent from resolution',()=>{
  const box=inbox();
  box.update(sample());box.update(sample(5));
  assert.equal(box.list().length,2);
  assert.equal(box.list('unread','Network').length,1);
  box.mark(box.list('','Network')[0].id);
  assert.equal(box.list('read').length,1);
  box.update(sample(10,{wan:[]}));
  assert.equal(box.list('alert').length,1);
  box.mark();
  assert.equal(box.list('unread').length,0);assert.equal(box.list('alert').length,1);
  box.update(sample(15));
  assert.equal(box.list('alert').length,0);assert.equal(box.list('unread').length,1);
  assert.doesNotMatch(JSON.stringify(box.list()),/private/);
});
test('partial data cannot manufacture WAN failures or client changes',()=>{
  const box=inbox();box.update(sample());
  box.update(sample(5,{wan:[],wifi:[],warnings:['network.interface.dump','iwinfo.info']}));
  assert.equal(box.list('alert','Network').length,0);
  assert.equal(box.list('alert','System').length,1);
  box.update(sample(10,{wifi:[{up:true,clientCount:5}]}));
  assert.equal(box.list('alert').length,0);
  assert.equal(box.list('','Wi-Fi').length,1);
  box.update(sample(15));
  assert.match(box.list('','Wi-Fi')[0].detail,/5 to 1/);
});
test('memory threshold uses available memory, events are capped and active warnings survive',()=>{
  const box=inbox();
  for(let i=0;i<120;i++){
    box.update(sample(i,{memory:{total:100,available:i===0?10:14},wifi:[{up:true,clientCount:i}]}));
  }
  assert.equal(box.list().length,80);assert.equal(box.list('alert').length,1);
  box.update(sample(121,{memory:{total:100,available:null,free:1}}));
  assert.equal(box.list('alert').length,1);
  box.update(sample(122,{uptime:3}));
  assert.equal(box.list('alert').length,0);
  assert.ok(box.list().some(e=>e.title==='Router uptime reset'));
});
