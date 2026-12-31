'use strict';
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const assert=require('node:assert/strict');
const read=file=>fs.readFileSync(path.join(__dirname,'../files',file),'utf8');
const factory=new Function('baseclass','rpc',read('www/luci-static/resources/simplify/connections.js'));
const acl=JSON.parse(read('usr/share/rpcd/acl.d/luci-app-simplify.json'))['luci-app-simplify'].read.ubus;
function setup(mock){
  const calls=[];
  const source=factory({extend:v=>v},{declare:({object,method,params,reject})=>{
    assert.ok(acl[object]?.includes(method));
    assert.equal(reject,true);
    return async(...args)=>{
      assert.equal(params.length,args.length);
      const name=[object,method,...args].join('.');
      calls.push(name);
      if(!Object.hasOwn(mock,name))throw Error('Private RPC error');
      return mock[name];
    };
  }});
  return {source,calls};
}
test('mobile protocols are distinct from a Wi-Fi uplink and no SIM information is projected',async()=>{
  const {source,calls}=setup({'network.interface.dump':{interface:[
    {interface:'wwan',proto:'dhcp',up:true},
    {interface:'cell0',proto:'QMI',l3_device:'wwan0',up:true,uptime:120,route:[{target:'::',mask:0}],data:{pin:'private'}},
    {interface:'cell1',proto:'modemmanager',up:false,uptime:-1,route:[{target:'0.0.0.0',mask:0,table:12}]}
  ]}});
  assert.deepEqual(await source.mobile(),[
    {name:'cell0',proto:'qmi',device:'wwan0',up:true,uptime:120,routed:true},
    {name:'cell1',proto:'modemmanager',device:null,up:false,uptime:null,routed:false}
  ]);
  assert.deepEqual(calls,['network.interface.dump']);
});
test('connection views expose only mobile and mesh, excluding guest and fixed WAN interfaces',async()=>{
  const {source}=setup({'network.interface.dump':{interface:[
    {interface:'smo_guest',up:false,proto:'static'},
    {interface:'lan',up:true,route:[{target:'192.168.1.0',mask:24}]},
    {interface:'vpn',up:false,route:[{target:'0.0.0.0',mask:0}]},
    {interface:'wan',up:true,route:[{target:'0.0.0.0',mask:0}]}
  ]}});
  assert.deepEqual(Object.keys(source).sort(),['mesh','mobile']);
  assert.deepEqual(await source.mobile(),[]);
});
test('mesh signal uses strongest valid peer and never projects keys, SSIDs or MAC addresses',async()=>{
  const {source,calls}=setup({
    'iwinfo.devices':{devices:['radio0','mesh0','mesh0','sta0']},
    'iwinfo.info.radio0':{mode:'Master',ssid:'private'},
    'iwinfo.info.mesh0':{mode:'Mesh Point',channel:36,frequency:5180,key:'private'},
    'iwinfo.info.sta0':{mode:'Client',signal:-18},
    'iwinfo.assoclist.mesh0':{results:[{mac:'private',signal:-77},{signal:-53},{signal:0}]}
  });
  assert.deepEqual(await source.mesh(),{partial:false,aps:1,
    mesh:[{device:'mesh0',peers:3,signal:-53,frequency:5180,channel:36}]});
  assert.deepEqual(calls.filter(c=>c.includes('assoclist')),['iwinfo.assoclist.mesh0']);
});
test('mesh handles partial visibility, missing telemetry, disconnected peers and service errors',async()=>{
  const {source}=setup({
    'iwinfo.devices':{devices:['m1','m2','m3']},
    'iwinfo.info.m1':{mode:'mesh'},
    'iwinfo.info.m2':{mode:'MeshPoint'},
    'iwinfo.assoclist.m2':{results:[]}
  });
  const status=await source.mesh();
  assert.equal(status.partial,true);
  assert.deepEqual(status.mesh.map(row=>[row.peers,row.signal]),[[null,null],[0,null]]);
  assert.equal(JSON.stringify(status).includes('Private'),false);
  await assert.rejects(source.mobile());
  await assert.rejects(setup({}).source.mesh());
});
test('an empty set of runtime interfaces does not create synthetic values',async()=>{
  const {source}=setup({'network.interface.dump':{interface:[]},'iwinfo.devices':{devices:[]}});
  assert.deepEqual(await source.mobile(),[]);
  assert.deepEqual(await source.mesh(),{aps:0,mesh:[],partial:false});
});
