"""Offline transport checks. The only enabled test module imports two local doubles."""
import os
from pathlib import Path
import subprocess
import tempfile

SOURCE = Path(__file__).resolve().parents[1] / 'files/usr/share/simplify/gateway.uc'
UCODE = os.environ.get('UCODE', 'ucode')
DOUBLE = r"""
export const wire = {calls:0, frees:0, redirects:0, connects:0, requests:0, writes:[],
                     response:201, payload:'{"success":true}', complete:true,
                     meta:{'content-type':'application/json; charset=utf-8'}};
let queued;
export function new(url, auth, callbacks) {
    wire.calls++;
    wire.url=url;
    wire.auth=auth;
    return {
        ssl_init:opts=>{wire.tls=opts; return !wire.tlsFailure;},
        set_timeout:ms=>{wire.timeout=ms; return true;},
        connect:()=>{wire.connects++; return !wire.connectFailure;},
        request:(method, options)=>{
            wire.requests++;
            wire.method=method;
            wire.options=options;
            queued=()=>{
                if (wire.nested) wire.nested();
                if (wire.timeoutError) {callbacks.error(1);return;}
                if (wire.exception) die('mock transport failure');
                callbacks.header_done();
                callbacks.data_read();
                callbacks.data_eof();
            };
            return true;
        },
        status:()=>({status:wire.response,data_eof:wire.complete}),
        get_headers:()=>wire.meta,
        read:n=>substr(wire.payload,0,n),
        redirect:()=>{wire.redirects++;},
        free:()=>{wire.frees++;}
    };
}
export function run(ms) { queued();return 1; }
export function cancelling() { return wire.cancelled; }
"""

CHECKS = r"""
import { post, LIVE_GATEWAY } from './under_test.uc';
import { wire } from './double.uc';
let count=0;
function check(ok, label) {
    if (!ok) die('FAILED: '+label);
    count++;
}
const token=sprintf('%043d',1);
const exampleRequestId='01234567-89ab-cdef-0123-456789abcdef';
const common={'Content-Type':'application/json','Idempotency-Key':exampleRequestId};
const vendor={...common,'X-API-Key':token};
const device={...common,Authorization:'Bearer sw1_'+token};
const radios=[{band:'2.4GHz',bssid:'02:01:02:03:04:10'},{band:'5GHz',bssid:'02:01:02:03:04:11'}];
const identity={osVersion:'1.0.3',radios};
const claim={...identity,serialNumber:'LAB-1',macAddress:'02:01:02:03:04:00',
             nonce:sprintf('%043d',2),model:'Lab / 2.0+'};
const setup={...identity,flow:'radio-v1',timezone:'Asia/Kuala_Lumpur'};
const poll={setupId:token};
function dispatch() {return post('hotspots',device,poll);}
function rejection(e,h,p) {
    let before=wire.calls;
    check(post(e,h,p).body.error==='invalid_request' && wire.calls===before,'invalid '+e);
}
if (!LIVE_GATEWAY) {
    check(post('enroll',vendor,claim).body.error==='gateway_disabled','enroll disabled');
    check(post('auth',device,setup).body.error==='gateway_disabled','auth disabled');
    check(dispatch().body.error==='gateway_disabled' && wire.calls===0,'poll disabled');
} else {
    for (let req in [['enroll',vendor,claim],['auth',device,setup],['hotspots',device,poll],
                     ['auth',{...common,Authorization:'Bearer '+token},setup]]) {
        let response=post(req[0],req[1],req[2]);
        check(response.status===201 && response.body.success===true,'send '+req[0]);
        check(wire.url==='https://register.simplify.network/os/v1/'+req[0] &&
              wire.auth===null && wire.method==='POST','exact origin, path and method');
        check(wire.timeout===15000 && wire.tls.verify===true &&
              wire.tls.ca_files[0]==='/etc/ssl/certs/ca-certificates.crt','verified TLS');
        check(sprintf('%J',wire.options.headers)===sprintf('%J',req[1]) &&
              wire.options.post_data===sprintf('%J',req[2]),'headers and payload only');
    }
    rejection('enroll',device,claim);
    rejection('auth',vendor,setup);
    rejection('hotspots',vendor,poll);
    rejection('enroll',{...vendor,'X-API-Key':token+'\n'},claim);
    rejection('auth',{...device,Authorization:device.Authorization+'\r\n'},setup);
    rejection('auth',{...device,Origin:'https://example.invalid'},setup);
    rejection('auth',{...device,'Idempotency-Key':uc(common['Idempotency-Key'])},setup);
    rejection('auth',{...device,Authorization:'Bearer sw1_short'},setup);
    rejection('auth',device,{...setup,callbackOrigin:'https://example.invalid'});
    rejection('auth',device,{...setup,radios:[radios[0],radios[0]]});
    rejection('auth',device,{...setup,radios:[{...radios[0],extra:true}]});
    rejection('auth',device,{...setup,radios:[{...radios[0],bssid:'01:00:00:00:00:01'}]});
    rejection('enroll',vendor,{...claim,serialNumber:''});
    rejection('enroll',vendor,{...claim,nonce:'x'});
    rejection('hotspots',device,{...poll,code:'0000000000'});
    rejection('hotspots?next=x',device,poll);
    wire.meta['retry-after']='13';
    for (let status in [202,429,502,503,504]) {
        wire.response=status;
        let r=dispatch();
        check(r.status===status && r.retryAfter===13,'retry '+status);
    }
    wire.meta['retry-after']='Mon, 01 Jan 2100 00:00:00 GMT';
    check(dispatch().retryAfter>10,'date Retry-After');
    wire.meta['retry-after']='-1';
    check(dispatch().retryAfter===0,'bad Retry-After');
    wire.response=307;
    wire.meta.location='https://example.invalid';
    check(dispatch().body.error==='invalid_gateway_response' && wire.redirects===0,'redirect rejected');
    wire.response=200;
    wire.meta['content-type']='text/html';
    check(dispatch().body.error==='invalid_gateway_response','unexpected content type');
    wire.meta={'content-type':'application/json','content-length':'17000'};
    check(dispatch().body.error==='invalid_gateway_response','large content length');
    delete wire.meta['content-length'];
    wire.payload=sprintf('%017000d',2);
    check(dispatch().body.error==='invalid_gateway_response','stream over limit');
    for (let body in ['[1]', 'bad JSON', 'null']) {
        wire.payload=body;
        check(dispatch().body.error==='invalid_gateway_response','body must be JSON object');
    }
    wire.response=409;
    wire.payload='{"error":"already_enrolled"}';
    check(dispatch().body.error==='already_enrolled','preserve gateway error');
    wire.meta['content-length']='800';
    check(dispatch().status===503,'incomplete response');
    delete wire.meta['content-length'];
    wire.complete=false;
    check(dispatch().status===503,'incomplete frame');
    wire.complete=true;
    let n=wire.connects;
    wire.tlsFailure=true;
    check(dispatch().body.error==='tls_unavailable' && wire.connects===n,'TLS fails closed');
    wire.tlsFailure=false;
    for (let key in ['connectFailure','timeoutError','cancelled']) {
        wire[key]=true;
        check(dispatch().status===503,key);
        wire[key]=false;
    }
    wire.exception=true;
    check(dispatch().body.error==='gateway_error','exception redacted');
    wire.exception=false;
    let nested;
    wire.nested=()=>{nested=dispatch();};
    check(dispatch().status===409 && nested.body.error==='busy','serialize and recover');
    check(wire.calls===wire.frees,'free every client exactly once');
}
print(count,' checks passed\n');
"""

def main():
    source = SOURCE.read_text()
    gate = 'export const LIVE_GATEWAY = false;'
    if source.count(gate) != 1:
        raise RuntimeError('This release must keep live gateway access disabled')
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root / 'double.uc').write_text(DOUBLE)
        (root / 'test.uc').write_text(CHECKS)
        for spec in ('uclient', 'uloop'):
            tag = f"from '{spec}';"
            if source.count(tag) != 1:
                raise RuntimeError('Could not substitute transport doubles')
            source = source.replace(tag, "from './double.uc';")
        if source.count("from './double.uc';") != 2 or 'require(' in source:
            raise RuntimeError('Refusing to use external dependencies')
        for enabled in (False, True):
            test = source.replace(gate, 'export const LIVE_GATEWAY = true;') if enabled else source
            (root / 'under_test.uc').write_text(test)
            result = subprocess.run([UCODE, 'test.uc'], cwd=root, capture_output=True,
                                    text=True, timeout=10)
            if result.returncode or result.stderr or not result.stdout.strip().endswith('checks passed'):
                raise RuntimeError(result.stderr or 'Transport checks did not finish cleanly')
            print('Double' if enabled else 'Disabled', result.stdout.strip())

if __name__ == '__main__':
    main()
