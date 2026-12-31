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

// Persist a deliberately narrow summary after confirmation. Retain the
// original sample pricing for the read-only fixture ledger, even if the
// host later changes the current policy. No keys or profile IDs survive.
export function completedSummary(draft,now) {
    let networks=[];
    for(let n in draft.networks) {
        push(networks,{hotspotId:n.hotspotId,ssid:n.ssid,bands:map(n.radios,r=>r.band),
            access:draft.access,pricing:draft.pricing,price:draft.price,
            currency:draft.currency,approved:[]});
    }
    return {networks,paid:draft.pricing==='Paid',anchor:now};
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

// Sample history for this router only. Iterate one entry per hotspot, never
// one per radio. GIGA changes, data volume and earnings are independent test
// values. Anchor the history once, so edits and reloads cannot rewrite it.
export function activity(summary,now) {
    const result={balance:null,scope:'router',updatedAt:now*1000,transactions:[]};
    if(!summary||!length(summary.networks))return result;
    result.balance=47.20;
    result.updatedAt=summary.anchor*1000;
    // Same deterministic sample values and times as the interactive demo.
    // A transaction ID includes the hotspot it belongs to on this router.
    for(let i=0;i<length(summary.networks);i++){
        const net=summary.networks[i];
        for(let k=0;k<39;k++){
            const at=summary.anchor-int(k*4/5)*86400-(k*7%20)*3600-i*60;
            push(result.transactions,{
                id:'SW-'+uc(substr(net.hotspotId,0,8))+'-'+(80517-k),
                hotspotId:net.hotspotId,at:at*1000,type:'Wi-Fi session',
                status:summary.paid && k===0?'Pending':'Completed',
                mb:95+(k*193+237*i+813)%1940,
                giga:summary.paid?(k%8+1)/10.0:0,
                earnings:summary.paid?((k*57+121+i*61)%250+20)/100.0:0,
                currency:net.currency
            });
        }
    }
    return result;
}
