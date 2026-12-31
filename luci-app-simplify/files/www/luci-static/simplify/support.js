'use strict';
// LuCI supplies the same read-only measurements used by Dashboard, Devices and Traffic.
// Only the current conversation lives in memory. No questions are sent over RPC.
(() => {
  const interval = Math.max(5, Number(L.env.pollinterval) || 5) * 1000;
  const routes = new Map([...document.querySelectorAll('#nav a[data-view]')].map(a=>[a.dataset.view,a.href]));
  let adapter,inventory,meter,pending;
  async function read() {
    try {
      adapter ??= await L.require('simplify.adapter');
      meter ??= (await L.require('simplify.monitor')).traffic(interval);
      const clients = async () => {
        if (!routes.has('devices')) return null;
        inventory ??= await L.require('simplify.devices');
        return inventory.read();
      };
      const [router,devices] = await Promise.all([adapter.read(), clients().catch(()=>null)]);
      const stats = meter.sample(router);
      const wan = router.wan.find(w=>w.up&&(w.default4||w.default6)) || router.wan.find(w=>w.up) || router.wan[0];
      const row = wan && stats.find(v=>v.name===wan.name);
      const data = ClaudiaAnswers.snapshot(router,wan,row?.points.at(-1),devices);
      const partial = router.warnings.length || (routes.has('devices') && (!devices || devices.warnings.length));
      SW.state(partial?'Partial data':'Live data','',partial?'weak':'');
      Claudia.update(data,partial?'Partial data':'Live data');
      return data;
    } catch {
      meter?.clear();
      SW.state('Disconnected','Router readings unavailable. Refresh or sign in again.','offline');
      Claudia.update(null,'Unavailable');
      return null;
    }
  }

  function refresh() {
    pending ??= read().finally(()=>{ pending=null; });
    return pending;
  }
  Claudia.mount(SW.$('support'),refresh,routes);
  SW.start(refresh,interval);
  window.addEventListener('pagehide',()=>{meter?.clear();Claudia.clear()},{once:true});
})();
