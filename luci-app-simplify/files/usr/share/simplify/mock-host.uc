'use strict';
// Local QEMU fixtures. No external provider credentials, network interface,
// router configuration or wireless passwords are available to this module.
const identities={
    Google:'Amira Lee', Facebook:'Mei Lin', Apple:'Evan Tan', WeChat:'Wei Chen'
};
const sessions={};
const denied=error=>({ok:false,error});

// The caller checks the LuCI session and ACLs again on every request. Keep
// the simulated social identity in memory only, keyed by a digest of that
// session. A restart requires sign-in again, even on an enrolled router.
export function account(key,owner,boot) {
    const s=sessions[key];
    if(!s || s.owner!==owner || s.boot!==boot)return null;
    return {provider:s.provider,name:identities[s.provider]};
}
export function login(key,owner,boot,p) {
    if (type(p.provider)!=='string'||!exists(identities,p.provider)||
        type(p.newUser)!=='bool'||type(p.registered)!=='bool')return denied('invalid_request');
    if (p.newUser&&!p.registered)return denied('registration_required');
    if (p.newUser!==p.registered)return denied('invalid_request');
    if (!exists(sessions,key)&&length(keys(sessions))>=32)delete sessions[keys(sessions)[0]];
    sessions[key]={owner,boot,provider:p.provider};
    return {ok:true};
}
export function logout(key) { delete sessions[key]; }

// r13 stored the local administrator but no provider identifier. Only the
// original LuCI administrator with the Google demo identity can resume an
// r13 lab setup. Never claim it on behalf of the first user to sign in.
export function owns(op,owner,user) {
    return !!user && (!op || (op.owner===owner && (op.provider??'Google')===user.provider));
}
export function resumable(op) {
    return op?.state==='awaiting' && !op.issued && !op.selection && !op.uncertain && !op.declined;
}

// Only retain the network settings needed for management after confirmation.
export function completedSummary(draft) {
    let networks=[];
    for(let n in draft.networks) {
        push(networks,{hotspotId:n.hotspotId,ssid:n.ssid,bands:map(n.radios,r=>r.band),
            access:draft.access,pricing:draft.pricing,price:draft.price,
            currency:draft.currency,approved:[]});
    }
    return {networks};
}
export function view(op,owner,user,router,pending) {
    let state='signedOut';
    if(user)state=owns(op,owner,user)?(op?.state??(pending?'starting':'idle')):'foreign';
    return {ok:true,router,account:user,state,canContinue:state==='awaiting' && resumable(op),
            networks:state==='completed'?(op.summary?.networks??[]):[]};
}

// This mock represents a policy in Simplify, never a UCI write. Public
// networks carry no approved list. Bound all edits before committing them.
export function edit(summary,p) {
    if (type(p.hotspotId)!=='string'||index(['Public','Private'],p.access)<0||
        index(['Free','Paid'],p.pricing)<0||type(p.approved)!=='array'||
        length(p.approved)>24||(p.access==='Public'&&length(p.approved)))
        return denied('invalid_options');
    let folded=[];
    for(let name in p.approved){
        if(type(name)!=='string'||!length(name)||length(name)>48||trim(name)!==name||
           match(name,/[[:cntrl:]<>]/)||index(folded,lc(name))>=0)return denied('invalid_name');
        push(folded,lc(name));
    }
    for(let n in summary?.networks??[]){
        if(n.hotspotId!==p.hotspotId)continue;
        n.access=p.access;n.pricing=p.pricing;n.approved=p.approved;
        n.price=p.pricing==='Paid'?2.50:0;
        return {ok:true};
    }
    return denied('not_registered');
}

// Aggregate MB only, once per network irrespective of the number of radios.
// The lab clock is Asia/Kuala_Lumpur (UTC+8). Index zero in daily is today.
export function usage(summary,now) {
    const usage=[];
    const hour=(int(now/3600)+8)%24;
    for(let i=0;i<length(summary?.networks??[]);i++){
        const hourly=[],daily=[];
        let today=0;
        for(let h=0;h<24;h++){
            const mb=h<=hour?15+(h*73+i*127)%210:0;
            push(hourly,mb);
            today+=mb;
        }
        push(daily,today);
        for(let day=1;day<31;day++) push(daily,500+(day*719+i*443)%2500);
        push(usage,{hotspotId:summary.networks[i].hotspotId,hourly,daily});
    }
    return {updatedAt:now*1000,usage};
}
