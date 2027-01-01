import assert from 'node:assert/strict';

const origin = process.env.SMOKE_MODEL_ORIGIN ?? 'http://127.0.0.1:4327';
const checkout = process.env.SMOKE_CHECKOUT;
const email = process.env.SMOKE_EMAIL;
const password = process.env.SMOKE_PASSWORD;
assert(new URL(origin).hostname === '127.0.0.1' && checkout && email && password, 'Use a disposable local server.');
let accessToken;
async function call(path, body) {
  const res = await fetch(new URL('/api' + path, origin), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(accessToken ? {Authorization:'Bearer '+accessToken} : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal:AbortSignal.timeout(180000),
  });
  const json = await res.json();
  assert(res.ok, `${path} returned ${res.status}: ${json.message ?? 'failed'}`);
  return json;
}
({accessToken}=await call('/auth/login',{email,password}));
let ticket=await call('/tickets',{title:'Rename a synthetic label',project:'Disposable Fixture',description:'In example.ts, change the label value from "before" to "after". Do not edit other files. Expect 1–2 engineering hours including review and verification.',comments:'Client: Can you confirm this is only a label change, with no other changes?'});
ticket=await call(`/tickets/${ticket.id}/analyze`,{revision:ticket.revision});
assert.equal(ticket.scope?.provenance?.source,'ollama',ticket.scope?.provenance?.warning??'No real Ollama estimate.');
assert.equal(ticket.scope.options.length,3);
console.log('PASS: real local Ollama produced a validated three-option draft.');
const scope={
  requirements:['Only in example.ts, change export const label = "before"; to export const label = "after";'],
  acceptanceCriteria:['The only changed file is example.ts, and label equals after.'],
  questions:[], reply:'Draft only.', selected:'Low',
  options:['Low','Medium','High'].map(level=>({level,includes:'Only change the existing label',excludes:'All other files',effort:'1–2 hours'}))
};
const saved=await fetch(new URL(`/api/tickets/${ticket.id}/scope`,origin),{method:'PUT',
  headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
  body:JSON.stringify({revision:ticket.revision,scope})});
assert(saved.ok,await saved.clone().text());
ticket=await saved.json();
ticket=await call(`/tickets/${ticket.id}/approve`,{revision:ticket.revision});
const map=await call('/delivery/mappings',{ticketId:ticket.id,kind:'local',location:checkout,ref:'main'});
const estimate=await call('/delivery/estimates',{ticketId:ticket.id,revision:ticket.revision,evidence:'Synthetic test fixture approval only.'});
const plan=await call('/coding/proposals',{ticketId:ticket.id,revision:ticket.revision,mappingId:map.id,estimateId:estimate.id,paths:['example.ts']});
assert.equal(plan.status,'awaiting-confirmation');
const draft=await call(`/coding/proposals/${plan.id}/generate`,{revision:plan.revision,baseCommit:plan.baseCommit});
assert.equal(draft.status,'draft-ready',draft.error);
assert.match(draft.patch,/\+export const label = "after";/);
const run=await call('/delivery/runs',{ticketId:ticket.id,revision:ticket.revision,mappingId:map.id,estimateId:estimate.id,patch:draft.patch});
assert.equal(run.status,'awaiting-build-approval');
const built=await call(`/delivery/runs/${run.id}/build`,{revision:run.revision,baseCommit:run.baseCommit,patchDigest:run.patchDigest});
assert.equal(built.status,'candidate-ready',built.failure);
console.log('PASS: actual Ollama drafted a usable patch after explicit consent, and a separate approval created an isolated Git candidate.');
