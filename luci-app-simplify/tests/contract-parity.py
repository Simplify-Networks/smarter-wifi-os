"""Compare gateway fixtures against the supplied Node reference and the router port.
The Node helper runs exclusively under tests with a fake clock and transport.
"""
import json
from pathlib import Path
import subprocess
from registration_service_test import APS, SHARED, SEPARATE, HIGH, PAIR, SIX, PUBLIC, LOW, DETAILS, ID, AUTH
from registration.service import _draft, _inventory

rows = [LOW, HIGH, SIX]
cases = [
    SHARED, SEPARATE,
    dict(PUBLIC,mode='single',networks=[dict(PAIR,radios=[HIGH])]),
    dict(PUBLIC,mode='single',networks=[dict(PAIR,radios=[SIX,LOW,HIGH])]),
    dict(PUBLIC,mode='single',pricing='Paid',access='Private',price=2.50,
         networks=[dict(PAIR,ssid='Home-ABC234Z@simplify',radios=[LOW,HIGH])]),
    dict(SHARED,mode='separate'), dict(SHARED,pricing='Paid'),dict(SEPARATE,mode='single'),
    dict(SHARED,networks=[dict(PAIR,radios=[LOW,LOW])]),
    dict(SHARED,networks=[dict(PAIR,radios=[dict(LOW,bssid=HIGH['bssid'])])]),
    dict(SHARED,networks=[dict(PAIR,password='',radios=[LOW])]),
    dict(SEPARATE,networks=[SEPARATE['networks'][0],SEPARATE['networks'][0]])
]
program = """
import { radioResult } from './os-reference/radio-contract.mjs';
import { authoriseRouter } from './os-reference/router-authorisation.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {cases,rows,details,requestId,setup}=JSON.parse(readFileSync(0,'utf8'));
const results=cases.map(body=>{
  try{const {success,...rest}=radioResult(body,rows);return rest}catch{return null}
});
let now=0, entries=0;
const credential='D'.repeat(43);
let login=0;
const draft=await authoriseRouter({credential,requestId,details,showLogin:url=>{
  assert.ok(url===setup.loginUrl);login++;
}},{
  wait:async ms=>{now+=ms},now:()=>now,
  transport:async(url,req)=>{
    const i=entries++;
    assert.ok(req.method==='POST' && req.headers.Authorization==='Bearer '+credential &&
      req.headers['Idempotency-Key']===requestId && !('Origin' in req.headers));
    assert.equal(url,'https://register.simplify.network/os/v1/'+(i?'hotspots':'auth'));
    const reply=(status,body,retry)=>({status,json:async()=>body,headers:{get:()=>retry}});
    if(!i){assert.deepEqual(JSON.parse(req.body),details);return reply(201,setup)}
    assert.ok(JSON.stringify({setupId:setup.setupId})===req.body);
    if(i===1)return reply(202,{status:'authorization_pending',interval:5,expiresIn:595},'11');
    if(i===2)return reply(503,{},'8');
    assert.equal(i,3);assert.equal(now,24000);
    return reply(200,cases[0])
  }
});
assert.equal(login,1);assert.deepEqual(draft,results[0]);
process.stdout.write(JSON.stringify(results));
"""
refs = json.loads(subprocess.check_output(
    ['node','--input-type=module','-e',program],cwd=Path(__file__).parent,
    input=json.dumps(dict(cases=cases,rows=rows,details=DETAILS,requestId=ID,setup=AUTH)),text=True))
for i,case in enumerate(cases):
    actual=_draft(case,_inventory(APS),())
    if actual:
        del actual['draftId']
        for network in actual['networks']:
            for row in network['radios']:
                del row['profile']
    assert (actual is not None)==(i<5) and actual==refs[i], f'unexpected result on vector {i}'
print(f'PASS {len(cases)} radio-v1 result vectors agree with the supplied radio-contract.mjs')
print('PASS supplied authorisation helper with intercepted auth, pending, Retry-After, retry and recovery')
