"""Offline tests of the packaged native ucode enrolment and inventory modules.

Set UCODE to the ucode executable, UCODE_LIB to its module directory if needed.
Only the storage roots/owner, global sync and hardware sources are substituted.
Never run through the production transport or read a real device credential.
"""
import fcntl
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

SOURCE = Path(__file__).resolve().parents[1] / "files/usr/share/simplify"
RUN = [os.getenv("UCODE", "ucode")]
if os.getenv("UCODE_LIB"):
    RUN.extend(["-L", os.environ["UCODE_LIB"] + "/*.so"])

HEADER = r"""
'use strict';
import * as e from './enrollment.uc';
import * as fs from 'fs';
const root=REPLACEME;
const device={macAddress:'02:55:90:00:01:02',serialNumber:'BOARD-1',model:'Router 1+',
  osVersion:'1.0.3',radios:[{band:'6GHz',bssid:'02:55:90:00:01:06'},
    {band:'2.4GHz',bssid:'02:55:90:00:01:04'},{band:'5GHz',bssid:'02:55:90:00:01:05'}]};
const key=e.randomToken(),issued='sw1_'+e.randomToken();
let count=0,trace=null;
function eq(x,y){return sprintf('%J',x)===sprintf('%J',y);}
function request(endpoint,headers,body){
    count++;
    trace={endpoint,headers,body,before:e.loadStore()};
    return {status:201,body:{success:true,deviceCredential:issued}};
}
function check(ok,id){if(!ok)die('test '+id);}
function first(){
    check(e.initStore(root),1);
    return e.loadStore();
}
function invalid(){
    let caught=false;
    try{first();}catch(_){caught=true;}
    check(caught,2);
}
function checkClaim(original){
    check(trace.endpoint==='enroll' && length(keys(trace.headers))===3,3);
    check(trace.headers['Content-Type']==='application/json' &&
          trace.headers['X-API-Key']===fs.readfile(root+'/enrollment.key') &&
          trace.headers['Idempotency-Key']===original.requestId,4);
    check(eq(original.payload,trace.body) && eq(original,trace.before.pending),5);
    check(length(keys(trace.body))===6 && length(trace.body.nonce)===43 &&
          length(original.requestId)===36,6);
    check(eq(trace.body.radios,[device.radios[1],device.radios[2],device.radios[0]]),7);
}
"""

def run(script, name="first", mock=False):
    root = base / name
    code = ((SOURCE / "enrollment.uc").read_text()
            .replace("/etc/simplify-private", str(root if not mock else base / "unused"))
            .replace("/etc/simplify-mock", str(root if mock else base / "unused"))
            .replace("const uid=0;", f"const uid={os.getuid()};")
            .replace("system(['/bin/sync'])", "0"))
    (base / "enrollment.uc").write_text(code)
    (base / "test.uc").write_text(HEADER.replace("REPLACEME", json.dumps(str(root))) + script)
    subprocess.run([*RUN, "test.uc"], cwd=base, check=True, timeout=10)


def private(name, key=True):
    root = base / name
    root.mkdir(mode=0o700)
    if key is not None:
        write(root / "enrollment.key", secrets.token_urlsafe(32) if key is True else key)
    return root


def write(path, content):
    path.write_text(content)
    path.chmod(0o600)


def state(root):
    path = root / "state.json"
    assert path.stat().st_mode & 0o777 == 0o600
    return json.loads(path.read_text())


def exercise_store():
    fleet_key = secrets.token_urlsafe(32)
    a = private("first", fleet_key)
    b = private("second", fleet_key)
    # Both routers use a single fleet key with no existing device inventory.
    assert (a / "enrollment.key").read_bytes() == (b / "enrollment.key").read_bytes()
    run("""
        const s=first();
        check(eq(s,{}) && e.credential(key) && e.credential(issued) && !e.credential(issued+'x'),10);
        const r=e.ensureCredential(s,device,request,10);
        check(r.ok && count===1 && r.credential===issued,11);
        checkClaim(trace.before.pending);
        check(eq(s,{credential:issued}) && eq(e.loadStore(),s),12);
        s.operation={state:'draft',requestId:e.uuid()};
        e.saveStore(s);
        check(eq(s,e.loadStore()),13);
    """)
    run("""
        const s=first();
        device.macAddress='02:55:90:00:02:02';
        device.serialNumber='BOARD-2';
        for (let row in device.radios) row.bssid=replace(row.bssid,':01:',':02:');
        check(e.ensureCredential(s,device,request,10).ok,14);
        checkClaim(trace.before.pending);
    """, "second")
    assert state(a)["credential"] != state(b)["credential"]
    write(b / "enrollment.key", secrets.token_urlsafe(32))
    before = state(b)
    run("check(e.ensureCredential(first(),null,request,0).ok && !count,18);", "second")
    assert state(b) == before
    descriptor = os.open(b, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        run("invalid();", "second")
    finally:
        os.close(descriptor)
    (a / "enrollment.key").unlink()
    run("""
        const s=first();
        check(s.operation.state==='draft' && e.ensureCredential(s,null,request,10).ok && !count,15);
        s.operation=null;
        e.saveStore(s);
        e.hold(s,'invalid_device');
        check(!e.resumeClaim(s),16);
    """)
    run("""
        const s=first();
        check(e.ensureCredential(s,device,request,50).error==='invalid_device' && count===0,17);
    """)
    (a / "state.json").unlink()
    run("invalid();")
    print("PASS fresh inventory, two devices, lock, key rotation, persistence, revocation and record loss")

    c = private("retry")
    run("""
        const s=first();
        const r=e.ensureCredential(s,device,function(ep,h,b){
            check(e.ensureCredential(s,device,request,100).error==='busy',20);
            request(ep,h,b);
            die('simulated lost response');
        },100);
        check(count===1 && r.error==='enrollment_pending' && r.retryAfter===5,21);
        checkClaim(trace.before.pending);
        check(e.ensureCredential(s,device,request,101).error==='enrollment_pending' && count===1,22);
    """, "retry")
    first = state(c)["pending"]
    run("""
        const s=first();
        device.osVersion='1.0.4';
        const changed={...device,serialNumber:'BOARD-2'};
        check(e.ensureCredential(s,changed,request,120).error==='pending_enrollment_mismatch' && !count,23);
        const r=e.ensureCredential(s,device,function(ep,h,b){
            request(ep,h,b);
            return {status:429,retryAfter:30};
        },120);
        checkClaim(trace.before.pending);
        check(r.retryAfter===30 && trace.body.osVersion==='1.0.3',24);
    """, "retry")
    repeated = state(c)["pending"]
    assert repeated["requestId"] == first["requestId"] and repeated["payload"] == first["payload"]
    run("""
        const s=first();
        check(e.ensureCredential(s,device,request,126).error==='enrollment_pending' && !count,25);
        const r=e.ensureCredential(s,device,function(ep,h,b){return {...request(ep,h,b),status:200};},180);
        check(r.ok && r.credential===issued && !s.pending && !e.loadStore().pending,26);
        checkClaim(trace.before.pending);
    """, "retry")
    print("PASS lost response, reboot, 429, Retry-After, original version, hardware mismatch and replay")

    d = private("retry-limit")
    run("""
        const s=first();
        let status=502;
        function transient(ep,h,b){ request(ep,h,b); return {status:status++}; }
        for(let i=0;i<3;i++){
            const r=e.ensureCredential(s,device,transient,i*100);
            check(r.retryAfter===(5<<i),30+i);
        }
        status=502;
        check(e.ensureCredential(s,device,transient,400).error==='gateway_unavailable' && count===4,33);
        check(e.ensureCredential(s,device,request,500).error==='gateway_unavailable' && count===4,34);
    """, "retry-limit")
    assert state(d)["hold"] == "gateway_unavailable"
    for i, (status, reason) in enumerate(((401, "invalid_enrollment_key"), (403, "device_not_authorised"),
                                         (403, "inventory_limit_reached"), (409, "already_enrolled"),
                                         (201, "invalid_gateway_response"))):
        name = f"denied-{i}"
        d = private(name)
        run("""
            const s=first();
            const r=e.ensureCredential(s,device,function(ep,h,b){
                request(ep,h,b);
                return {status:STATUS,body:{error:'REASON',success:true,deviceCredential:key}};
            },0);
            check(r.error==='REASON' && count===1,35);
        """.replace("STATUS", str(status)).replace("REASON", reason), name)
        saved = state(d)
        assert saved["hold"] == reason and saved.get("pending")
        run("""
            const s=first();
            check(e.ensureCredential(s,device,request,800).error==='REASON' && !count,36);
            const original=s.pending;
            if (s.hold==='inventory_limit_reached'){
                check(e.resumeClaim(s),37);
                check(e.ensureCredential(s,device,request,801).ok && count===1,38);
                checkClaim(original);
            }
            else if (s.hold!=='invalid_enrollment_key') check(!e.resumeClaim(s),39);
        """.replace("REASON", reason), name)
    print("PASS bounded retry, denied key/device, reviewed quota, duplicate and malformed response")

    d = private("failure")
    run("""
        const s=first();
        const r=e.ensureCredential(s,device,function(ep,h,b){
            fs.mkdir(root+'/state.json.new',0700);
            return request(ep,h,b);
        },0);
        check(r.error==='storage_error' && count===1 && !s.credential && s.pending,40);
    """, "failure")
    assert "pending" in state(d)
    (d / "state.json.new").rmdir()
    run("""
        const s=first(), original=s.pending;
        check(e.ensureCredential(s,device,request,100).ok,41);
        checkClaim(original);
    """, "failure")
    write(d / "state.json", "{")
    run("invalid();", "failure")
    write(d / "state.json", '{"credential":"bad"}')
    run("invalid();", "failure")
    d = private("unsafe")
    (d / "enrollment.key").chmod(0o644)
    run("check(e.ensureCredential(first(),device,request,0).error==='storage_error' && !count,42);", "unsafe")
    (d / "state.json").symlink_to(d / "enrollment.key")
    run("invalid();", "unsafe")
    d = private("legacy", None)
    write(d / "device.key", secrets.token_urlsafe(32)+"\n")
    run("check(e.ensureCredential(first(),null,request,0).ok && !count,43);", "legacy")
    d = private("missing", None)
    run("check(e.ensureCredential(first(),device,request,0).error==='provisioning_required' && !count,44);", "missing")
    assert not list(d.iterdir())
    run("check(e.ensureCredential(first(),device,request,0).ok && count===1,45);", "sandbox", mock=True)
    assert len((base / "sandbox/enrollment.key").read_bytes()) == 43
    print("PASS failed write, crash recovery, malformed storage, unsafe permissions, legacy and mock isolation")


def exercise_inventory():
    code = ((SOURCE / "inventory.uc").read_text()
            .replace("import { readfile } from 'fs';", "import { readfile } from './fixture.uc';")
            .replace("import { cursor } from 'uci';", "import { cursor } from './fixture.uc';"))
    (base / "inventory.uc").write_text(code)
    (base / "fixture.uc").write_text("""
export const files={}, sections={};
export function readfile(path){return files[path];}
export function cursor(){
    return {
        get_all:function(config,id){return sections[id];},
        foreach:function(config,kind,cb){
            for (let id,section in sections) if (section['.type']===kind) cb(section);
        }
    };
}
""")
    (base / "inventory-test.uc").write_text(Path(__file__).with_name("enrollment-inventory.uc").read_text())
    subprocess.run([*RUN, "inventory-test.uc"], cwd=base, check=True, timeout=10)
    print("PASS actual AP bindings, optional 6 GHz, guest and linked exclusions, board identity")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmpdir:
        base = Path(tmpdir)
        exercise_inventory()
        exercise_store()
