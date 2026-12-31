'use strict';
// Fictional hosted page only. The router never receives account details or verification codes.
const DemoPortal=(()=>{
  const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const label=band=>band.replace('GHz',' GHz');
  const button=(id,value,primary=false)=>`<button type="button" class="btn${primary?' primary':''}" id="${id}">${value}</button>`;
  const providers=['Google','Facebook','Apple','WeChat'];
  async function mount(host,load,submit,account){
    const get=id=>host.querySelector('#'+id);
    const alert=text=>{const a=get('portal-error');if(a){a.textContent=text;a.scrollIntoView?.({block:'nearest'})}};
    const on=(id,fn)=>get(id).onclick=fn;
    function screen(title,body){
      host.innerHTML='<div class="portal-brand"><span class="brand" aria-label="Simplify"></span><span class="muted small">Mock gateway</span></div>'+
        '<h2 tabindex="-1">'+title+'</h2>'+body+'<p class="sw-reg-error" role="alert" id="portal-error"></p>';
      host.querySelector('h2').focus({preventScroll:true});
      host.closest('dialog')?.scrollTo?.(0,0);
    }
    const expired=()=>screen('Setup unavailable','<p>This link is expired or already used. Return to Wi-Fi settings to continue.</p>');
    screen(account?'Create Smarter WiFi':'Sign in to Smarter WiFi','<p role="status">Checking your router…</p>');
    let data;
    try{data=await load()}catch{}
    if(!data?.ok||!data.page||!Array.isArray(data.bands)||!data.bands.length)return expired();
    const bands=['2.4GHz','5GHz','6GHz'].filter(b=>data.bands.includes(b));
    if(!bands.length)return expired();
    let selected=new Set(bands),shared=true,names={},busy=false;
    const invoke=async args=>{
      if(busy||!host.isConnected)return null;
      busy=true;
      const controls=[...host.querySelectorAll('button,input,select')].filter(e=>!e.disabled);
      controls.forEach(e=>e.disabled=true);
      try{return await submit({page:data.page,...args})}
      catch{return {ok:false,error:'unavailable'}}
      finally{busy=false;controls.forEach(e=>e.disabled=false)}
    };
    function login(){
      screen('Sign in to Smarter WiFi',`<p class="portal-identity">${escape(data.model||'Smarter WiFi router')}</p>
        <p class="small muted">Choose a sample account. No real social account is used.</p>
        <div class="portal-providers">${providers.map(n=>button(n,'Continue with '+n)).join('')}</div>
        <label class="portal-check"><input id="newUser" type="checkbox">Try first-time registration</label>`+button('decline','Decline'));
      for(const provider of providers)on(provider,()=>get('newUser').checked?signup(provider):signin(provider,false));
      on('decline',async()=>{await invoke({declined:true});screen('Setup declined','<p>Return to Wi-Fi settings. Nothing has changed.</p>')});
    }
    async function signin(provider,newUser){
      const r=await invoke({provider,newUser,registered:newUser});
      if(!r)return;
      if(!r.ok){
        if(account){
          screen('Couldn’t start setup','<p>Please return to Your Smarter WiFi and check your sign-in.</p>'+button('retry','Try again',true));
          on('retry',()=>signin(provider,newUser));
          return;
        }
        return alert('Sign-in did not finish. Try again or return to Wi-Fi settings to cancel.');
      }
      configure();
    }
    function signup(provider){
      screen('Verify your mobile',`<p>Sample number · +60 1X ··· 0186</p>
        <div class="portal-options" role="group" aria-label="Verification method">${button('whatsapp','WhatsApp')}${button('sms','SMS')}</div>
        <p class="small muted">Choose how to receive the sample code. No message will be sent.</p>`+button('back','Back'));
      on('back',login);
      for(const id of ['whatsapp','sms'])on(id,()=>{
        screen('Verify your mobile',`<p id="sent">Sample ${id==='sms'?'SMS':'WhatsApp'} code · 246810</p>
          <label>Mobile verification code<input id="mobile" inputmode="numeric" maxlength="6" autocomplete="off"></label>`+
          button('resend','Resend sample code')+button('verify','Verify mobile',true));
        on('resend',()=>{get('sent').textContent='New sample code · 246810';get('mobile').value='';get('mobile').focus()});
        on('verify',()=>{
          if(get('mobile').value!=='246810')return alert('Use the sample code shown above.');
          screen('Complete your account','<p>Review the sample profile for this demo.</p><label>Name<input id="profile" value="Nadia Wong" readonly></label>'+
            '<label>Email<input id="email" value="nadia@example.invalid" readonly></label><label class="portal-check"><input type="checkbox" id="agree">Register this sample account</label>'+button('register','Continue',true));
          on('register',()=>{
            if(!get('agree').checked)return alert('Confirm the sample account details.');
            screen('Verify your email','<p>Use 135790 to verify the sample email.</p><label>Email verification code<input id="email-code" inputmode="numeric" maxlength="6" autocomplete="off"></label>'+button('verify-email','Verify email',true));
            on('verify-email',()=>get('email-code').value==='135790'?signin(provider,true):alert('Use the sample email code shown above.'));
          });
        });
      });
    }
    function configure(){
      const help={
        '2.4GHz':'Wider coverage for everyday devices and smart home equipment.',
        '5GHz':'Faster connections for streaming, calls and gaming near the router.',
        '6GHz':'More room for high-speed connections on compatible devices near the router.'
      };
      const choice=(id,title,opts,description)=>`<fieldset id="portal-${id}"><legend>${title}</legend>
        <div class="portal-options">${opts.map(([value,text])=>`<label><input type="radio" name="${id}" value="${value}"
          id="${value}" aria-describedby="${id}-hint" ${value==='single'?'checked':''}><span>${text}</span></label>`).join('')}</div>
        <p class="small muted" id="${id}-hint" aria-live="polite">${description}</p></fieldset>`;
      // A fictional location and local rate from the mock gateway. No
      // geolocation request or guest profile is included in the payload.
      screen('Create Smarter WiFi',`
        <p class="portal-model muted">${escape(data.model||'Smarter WiFi router')}</p>
        <div class="portal-setup">
          <div class="portal-column">
            ${choice('access','Who can connect?',[['Public','Public'],['Private','Private']],
              'Public lets nearby Smarter WiFi users connect with One Touch Connect. Private lets you approve users in Manage Smarter WiFi.')}
            ${choice('pricing','Pricing',[['Free','Free'],['Paid','Paid']],
              'Free and Paid work with either access mode. The sample price is MYR 2.50.')}
            <fieldset class="portal-location"><legend>Wi-Fi location</legend>
              <strong>Kuala Lumpur, Malaysia</strong>
              <label class="portal-check"><input type="checkbox" id="location">I confirm this sample location and allow Simplify to use it.</label>
            </fieldset>
          </div>
          <div class="portal-column">
            <fieldset><legend>Which networks would you like to use?</legend>
              <div class="portal-bands">${bands.map(b=>`<label class="portal-check">
                <input class="band" type="checkbox" value="${b}" checked>
                <span><strong>${label(b)}</strong><span class="muted">${help[b]}</span></span></label>`).join('')}</div>
            </fieldset>
            <details class="portal-guest"><summary>Guest Wi-Fi <span class="muted">Preview only</span></summary>
              <p>Give visitors internet access while keeping your main network separate.</p>
              <p class="muted">The gateway can’t register guest networks yet. Your guest name, password and isolation settings will stay unchanged.</p>
            </details>
            ${choice('mode','How should your Wi-Fi appear?',[['single','One Wi-Fi name'],['separate','Separate Wi-Fi names']],'')}
            <div id="names"></div>
            <p id="name-hint" class="small muted"></p>
          </div>
          <div class="portal-finish">
            <p class="small muted">Creating Smarter WiFi reserves this router even if you select only one band. Your Wi-Fi changes after you choose <strong>Save &amp; Apply</strong>.</p>
            ${button('create','Create Smarter WiFi',true)}
          </div>
        </div>`);
      const locationRequired='Confirm the sample location.';
      get('location').onchange=()=>{
        const error=get('portal-error');
        if(get('location').checked&&error.textContent===locationRequired)error.textContent='';
      };
      const tips={
        Public:'Any nearby Smarter WiFi user can connect automatically with One Touch Connect.',
        Private:'Only approved users can connect. Add them in Manage Smarter WiFi after setup.',
        Free:'Eligible users can connect without paying.',
        Paid:'Earn when eligible users pay to connect. Simplify’s sample rate is MYR 2.50.'
      };
      for(const input of host.querySelectorAll('input[name=access],input[name=pricing]')){
        input.onchange=()=>{get(input.name+'-hint').textContent=tips[input.value]};
      }
      function fields(){
        selected=new Set([...host.querySelectorAll('.band:checked')].map(x=>x.value));
        get('portal-mode').hidden=selected.size<2;
        shared=selected.size<2||get('single').checked;
        get('mode-hint').textContent=shared?
          'Use one name and password across the selected bands. Your device chooses which band to use.':
          'Give each selected band its own name and password so you can choose which one to join.';
        // Preserve the remaining band's name when narrowing a split setup.
        const values=selected.size&&get('single').checked?['shared']:[...selected];
        get('names').innerHTML=values.map((key,i)=>`<label>${shared?'Wi-Fi name':label(key)+' name'}<input autocomplete="off" id="name-${i}" aria-describedby="name-hint" value="${escape(names[key]||'')}" placeholder="${shared?'Home':'Home'+(i+1)}"></label>`).join('');
        get('names').hidden=!selected.size;
        get('name-hint').textContent=selected.size?'Use letters, numbers, dots and hyphens. Each name can be up to 15 UTF-8 bytes.':'Choose at least one Wi-Fi band to continue.';
        values.forEach((key,i)=>get('name-'+i).oninput=e=>names[key]=e.target.value);
        get('create').disabled=!selected.size;
      }
      for(const c of host.querySelectorAll('.band,input[name=mode]'))c.onchange=fields;
      fields();
      on('create',async()=>{
        const access=host.querySelector('input[name=access]:checked')?.value,pricing=host.querySelector('input[name=pricing]:checked')?.value;
        const networks=shared?[{wifiName:get('name-0').value,bands:[...selected]}]:[...selected].map((b,i)=>({wifiName:get('name-'+i).value,bands:[b]}));
        const used=new Set();
        for(const {wifiName:n} of networks){
          if(!n||!/^[\p{L}\p{N}.-]+$/u.test(n)||new TextEncoder().encode(n).length>15)return alert('Enter a valid name for each selected network.');
          if(used.has(n.toLowerCase()))return alert('Give each network a distinct name.');
          used.add(n.toLowerCase());
        }
        if(!access||!pricing){
          host.querySelector('input[name='+(access?'pricing':'access')+']').focus();
          return alert('Choose access and pricing.');
        }
        if(!get('location').checked)return alert(locationRequired);
        const country='MY',timezone='Asia/Kuala_Lumpur';
        const r=await invoke({mode:shared?'single':'separate',networks,country,timezone,latitude:3.1,longitude:101.2,access,pricing});
        if(!r)return;
        if(!r.ok){
          if(['sign_in_required','expired_link','stale_setup'].includes(r.error))return expired();
          return alert(({incompatible_radios:'These bands cannot share a password on this router. Choose fewer bands or select Separate Wi-Fi names.',pricing_unavailable:'Paid Wi-Fi is unavailable for this location. Choose Free or try later.',invalid_name:'Use distinct valid network names.'})[r.error]||'Check your selections and try again.');
        }
        screen('Setup submitted','<p>Review the new Wi-Fi details, choose Save &amp; Apply and reconnect. Select Keep changes to open your dashboard.</p>');
      });
    }
    if(account){
      if(!providers.includes(account.provider))return expired();
      return signin(account.provider,account.newUser===true);
    }
    login();
  }
  return {mount};
})();
