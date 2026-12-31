// The LuCI dispatcher enforces the POST, session, ACL and CSRF token.
// Only the web server's TLS flag counts. Never trust forwarded headers.
return {
    reveal: function() {
        const id=http.formvalue('draftId');
        http.header('Cache-Control','no-store, private');
        http.header('Pragma','no-cache');
        if (http.getenv('HTTPS')!=='on'||!ctx.authsession||type(id)!='string'||length(id)!==36) {
            http.status(403,'Forbidden');
            http.prepare_content('application/json');
            http.write_json({ok:false,error:'unauthorized'});
            return;
        }
        const reply=ubus.call('simplify.registration','reveal',{session:ctx.authsession,draftId:id});
        http.prepare_content('application/json');
        http.write_json(reply||{ok:false,error:'reveal_unavailable'});
    }
};
