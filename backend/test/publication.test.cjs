require('reflect-metadata');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {publishExact, getWriteSettings, createOnlyPushArgs}=require('../dist/module/delivery/github-publication.js');
const {PublicationLedger}=require('../dist/module/delivery/publication-ledger.js');

const p={ repository:'owner/project', branch:'feature/review', baseBranch:'main',
 baseCommit:'a'.repeat(40), candidateCommit:'b'.repeat(40), title:'Reviewed change', body:'The human reviewed this exact body.' };
function fixture(opts={}) {
 const refs=new Map([[p.baseBranch,p.baseCommit]]);
 const log=[];
 const pulls=[];
 const remote={
   repository:async()=>({full_name:p.repository,private:true}),
   ref:async branch=>refs.get(branch)??null,
   pulls:async()=>pulls,
   push:x=>{log.push('push');refs.set(x.branch,x.candidateCommit);if(opts.pushTimedOut)throw Error('timeout after push');},
   create:async x=>{log.push('create');pulls.push({state:'open',draft:true,
    head:{ref:x.branch,sha:x.candidateCommit,repo:{full_name:x.repository}},base:{ref:x.baseBranch,repo:{full_name:x.repository}},
    number:4,title:x.title,body:x.body});if(opts.createTimedOut)throw Error('timeout after creation');}
 };
 return {remote,refs,log,pulls};
}
test('verify exact commit and draft after uncertain writes, then do not duplicate on retry',async()=>{
 const f=fixture({pushTimedOut:true,createTimedOut:true});
 let guardCalls=0;
 const grant=()=>{guardCalls++;};
 const first=await publishExact(f.remote,p,grant);
 assert.equal(first.status,'published');
 assert.equal(first.pullUrl,'https://github.com/owner/project/pull/4');
 assert.equal(first.branchSha,p.candidateCommit);
 assert.equal(guardCalls,2);
 assert.deepEqual(f.log,['push','create']);
 const again=await publishExact(f.remote,p,grant);
 assert.deepEqual(again,first);
 assert.deepEqual(f.log,['push','create']);
 assert.equal(guardCalls,2);
});
test('block collisions, moved base, public repo, and mismatched existing drafts without writing',async()=>{
 const f=fixture();
 f.refs.set(p.branch,'c'.repeat(40));
 const never=()=>{throw Error('write guard should not run');};
 assert.equal((await publishExact(f.remote,p,never)).status,'blocked');
 f.refs.delete(p.branch);f.refs.set(p.baseBranch,'d'.repeat(40));
 assert.equal((await publishExact(f.remote,p,never)).status,'blocked');
 f.refs.set(p.baseBranch,p.baseCommit);f.refs.set(p.branch,p.candidateCommit);
 f.pulls.push({number:99,state:'closed',draft:true});
 assert.equal((await publishExact(f.remote,p,never)).status,'blocked');
 f.remote.repository=async()=>({full_name:p.repository,private:false});
 assert.equal((await publishExact(f.remote,p,never)).status,'blocked');
 assert.deepEqual(f.log,[]);
});
test('do not create a PR without exact remote push confirmation',async()=>{
 const f=fixture();
 f.remote.push=()=>{f.log.push('push');throw Error('transport offline');};
 const result=await publishExact(f.remote,p,()=>{});
 assert.equal(result.status,'uncertain');
 assert.equal(result.branchSha,undefined);
 assert.deepEqual(f.log,['push']);
});
test('ledger approval is exact, QA change invalidates it and write settings are opt-in', async t=>{
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 const env={ASANA_GITHUB_ALLOW_WRITE:'true', ASANA_GITHUB_WRITE_REPOSITORIES:p.repository,
    ASANA_GITHUB_WRITE_TOKEN:'github_pat_'+'synthetic_test_'.repeat(4)};
 for(const key of Object.keys(env)) {
   const prev=process.env[key];
   delete process.env[key];
   t.after(()=>{if(prev===undefined)delete process.env[key];else process.env[key]=prev;});
 }
 assert.equal(getWriteSettings().enabled,false);
 const f=fixture();
 let q='qa-first';
 const ledger=new PublicationLedger(db,'not-used',(_id,commit)=>({
   checkout:'not-used',revision:4,candidateCommit:commit,baseCommit:p.baseCommit,repository:p.repository,baseBranch:p.baseBranch,qaDigest:q
 }),()=>{},()=>f.remote);
 assert.throws(()=>ledger.preview('candidate', {...p,revision:4}),e=>e.getStatus()===503);
 Object.assign(process.env,env);
 const preview=ledger.preview('candidate',{...p,revision:4});
 assert.equal(preview.status,'awaiting-publication-approval');
 await assert.rejects(ledger.confirm('candidate',preview.id,{approvalDigest:'wrong'}),e=>e.getStatus()===409);
 q='changed';
 await assert.rejects(ledger.confirm('candidate',preview.id,{approvalDigest:preview.approvalDigest}),e=>e.getStatus()===409);
 assert.deepEqual(f.log,[]);
 const next=ledger.preview('candidate',{...p,revision:4});
 assert.notEqual(preview.approvalDigest,next.approvalDigest);
 const result=await ledger.confirm('candidate',next.id,{approvalDigest:next.approvalDigest});
 assert.equal(result.status,'published');
 assert.equal((await ledger.confirm('candidate',next.id,{approvalDigest:next.approvalDigest})).pullNumber,4);
 assert.deepEqual(f.log,['push','create']);
});

test('real Git create-only lease protects a local synthetic remote from overwrite', t=>{
 const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=require('node:fs');
 const {join}=require('node:path');
 const {tmpdir}=require('node:os');
 const {spawnSync}=require('node:child_process');
 const dir=mkdtempSync(join(tmpdir(),'publication-lease-fixture-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const source=join(dir,'source'), remote=join(dir,'remote'), transport=join(dir,'transport');
 for (const dest of [source,remote,transport]) mkdirSync(dest);
 const commands=(cwd,...args)=>spawnSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',...args],
   {cwd,encoding:'utf8',env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
 const ok=(cwd,...args)=>{const r=commands(cwd,...args);assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
 ok(source,'init','-b','main','--template=');
 writeFileSync(join(source,'sample.txt'),'one\n');
 ok(source,'add','sample.txt');
 ok(source,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Fixture baseline');
 const original=ok(source,'rev-parse','HEAD');
 writeFileSync(join(source,'sample.txt'),'two\n');
 ok(source,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-am','Fixture candidate');
 const candidate=ok(source,'rev-parse','HEAD');
 ok(remote,'init','--bare','--template=');
 ok(transport,'init','--bare','--template=');
 ok(transport,'fetch','--no-tags','--no-recurse-submodules','--',source,candidate);
 assert.equal(ok(transport,'rev-parse','FETCH_HEAD'),candidate);
 ok(transport,...createOnlyPushArgs(remote,original,'feature/review'));
 const refusal=commands(transport,...createOnlyPushArgs(remote,candidate,'feature/review'));
 assert.notEqual(refusal.status,0);
 assert.equal(ok(remote,'rev-parse','refs/heads/feature/review'),original);
 ok(transport,...createOnlyPushArgs(remote,candidate,'feature/new'));
 assert.equal(ok(remote,'rev-parse','refs/heads/feature/new'),candidate);
});
