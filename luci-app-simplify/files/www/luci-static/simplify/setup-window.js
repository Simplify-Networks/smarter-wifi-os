'use strict';
// The packaged QEMU wizard runs only after the local service accepts its
// mock ticket. Real HTTPS sign-in URLs never use this fragment.
(()=>{
  const match=/^#mock-setup=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  if(!match)return;
  history.replaceState(null,'',location.pathname+location.search);
  const main=document.createElement('main');
  main.className='card portal';
  main.textContent='Opening sample sign-in…';
  document.body.className='sw-portal-page';
  document.body.replaceChildren(main);
  async function open(){
    try{
      const service=await L.require('simplify.registration');
      const ticket=match[1];
      const details=await service.request('mockDetails',{ticket});
      if(!details.ok)throw Error();
      await new Promise((resolve,reject)=>{
        const tag=document.createElement('script');
        tag.src='/luci-static/simplify/hosted.js';
        tag.onload=resolve;tag.onerror=reject;document.head.append(tag);
      });
      await DemoPortal.mount(main,async()=>details,
        body=>service.request(body.mode?'mockCreate':'mockSignIn',body));
    }catch{main.textContent='This sample link is unavailable. Return to Wi-Fi settings to continue.'}
  }
  if(L.loaded)open();else document.addEventListener('luci-loaded',open,{once:true});
})();
