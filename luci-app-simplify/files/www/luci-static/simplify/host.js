'use strict';
// Defer to LuCI for session and ACL checks. No identity or credentials in links.
(()=>{
  if(location.hash.startsWith('#mock-setup='))return;
  const {$,toast,icon}=SW, root=$('host');
  const request=async(action,p)=>(await L.require('simplify.registration')).request(action,p);
  const go=key=>location.assign(document.querySelector('[data-view="'+key+'"]').href);
  function mount(){
    return YourWifi.mount({request,icon,toast,root,assets:'/luci-static/simplify/assets/',
      setup:SW.beginSetup,go,onSignout(){
        if($('registration-review')&&!$('registration-review').hidden)location.reload();
      }});
  }
  if(root){
    let mounted=false;
    SW.start(async()=>{
      if(mounted)await YourWifi.refresh();
      else {await mount();mounted=true}
      SW.state('Router connected');
    });
  }else if(L.loaded)mount();
  else document.addEventListener('luci-loaded',mount,{once:true});
})();
