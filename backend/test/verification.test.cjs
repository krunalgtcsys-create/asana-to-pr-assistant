const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chmodSync, mkdtempSync, mkdirSync, readlinkSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { snapshotCandidate, runIsolated, readProfiles } = require('../dist/module/verification/verification.runner.js');
const { VerificationService } = require('../dist/module/verification/verification.service.js');

function git(cwd, ...args) {
  return execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','user.name=Test fixture','-c','user.email=test@example.test',...args],
    { cwd,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},stdio:['ignore','pipe','pipe'] }).toString().trim();
}
function fixture(credential=false) {
  const dir=mkdtempSync(join(tmpdir(),'scope-verification-test-'));
  const checkout=join(dir,'repo');
  mkdirSync(checkout,{mode:0o700});
  const marker=join(dir,'private-host-marker');
  writeFileSync(marker,'synthetic marker',{mode:0o600});
  const net=readlinkSync('/proc/self/ns/net');
  const contents=[
    'from pathlib import Path',
    'import os',
    'assert os.environ["HOME"] == "/tmp/private-home"',
    'assert os.readlink("/proc/self/ns/net") != '+JSON.stringify(net),
    'assert not Path('+JSON.stringify(marker)+').exists()',
    'assert not Path(".git").exists()',
    'assert not Path("untracked.txt").exists()',
    'try:',
    '  Path("write-test.txt").write_text("blocked")',
    'except OSError:',
    '  pass',
    'else:',
    '  raise AssertionError("source was writable")',
    'print("candidate passed offline")',
  ].join('\n');
  for (const [name,text] of Object.entries({'case.py':contents,'fail.py':'raise SystemExit(7)','wait.py':'import time; time.sleep(10)','empty.py':'pass'}))
    writeFileSync(join(checkout,name),text);
  if(credential)writeFileSync(join(checkout,'.env.local'),'not a real secret');
  git(checkout,'init','-q');git(checkout,'add','.');git(checkout,'commit','-qm','fixture');
  const commit=git(checkout,'rev-parse','HEAD');
  writeFileSync(join(checkout,'untracked.txt'),'Must not be seen');
  return {dir,checkout,commit};
}
const profile=(checkout,file,timeoutMs=3000)=>({id:'python-test',checkout,executable:'/usr/bin/python3',args:[file],timeoutMs});

test('verification executes only committed candidate files without surrounding project, credentials or network; distinguishes failures and timeouts', async()=>{
  const {dir,checkout,commit}=fixture();
  try {
    const pass=await runIsolated(profile(checkout,'case.py'),checkout,commit);
    assert.equal(pass.status,'passed',pass.output);
    assert.match(pass.output,/candidate passed offline/);
    const fail=await runIsolated(profile(checkout,'fail.py'),checkout,commit);
    assert.equal(fail.status,'failed',fail.output);assert.equal(fail.exitCode,7);
    const timed=await runIsolated(profile(checkout,'wait.py',300),checkout,commit);
    assert.equal(timed.status,'timed-out',timed.output);
    assert.equal(timed.exitCode,null);
  } finally{rmSync(dir,{recursive:true,force:true});}
});

test('verification blocks tracked credential-like paths before any runner launches',()=>{
  const {dir,checkout,commit}=fixture(true);
  try { assert.throws(()=>snapshotCandidate(checkout,commit,join(dir,'snapshot')), e=>e.getStatus()===409); }
  finally{rmSync(dir,{recursive:true,force:true});}
});

test('verification binds approved profile, candidate and exact plan, rejects replay and hidden commands',async()=>{
  const {dir,checkout,commit}=fixture();
  const oldDb=process.env.ASANA_DB_PATH;
  const oldConfig=process.env.ASANA_TEST_PROFILES_JSON;
  process.env.ASANA_DB_PATH=':memory:';
  const config=join(dir,'profiles.json');
  process.env.ASANA_TEST_PROFILES_JSON=config;
  const original=profile(checkout,'case.py');
  writeFileSync(config,JSON.stringify([original]),{mode:0o600});
  const verify=new VerificationService({
    candidateForVerification(runId,candidateCommit){
      assert.equal(runId,'run-fixture');assert.equal(candidateCommit,commit);
      return {checkout,sourceCheckout:checkout,ticketId:'ticket-fixture',revision:4,candidateCommit};
    }
  });
  const details={runId:'run-fixture',candidateCommit:commit,profileId:original.id};
  try{
    assert.equal(verify.available(details.runId,commit).profiles.length,1);
    assert.throws(()=>verify.plan({...details,executable:'/usr/bin/other'}),e=>e.getStatus()===400);
    const rejected=verify.plan(details);
    assert.equal(rejected.status,'awaiting-approval');
    await assert.rejects(()=>verify.start(rejected.id,{confirm:false}),e=>e.getStatus()===400);
    assert.equal(verify.get(rejected.id).status,'awaiting-approval');
    writeFileSync(config,JSON.stringify([profile(checkout,'empty.py')]));
    await assert.rejects(()=>verify.start(rejected.id,{confirm:true}),e=>e.getStatus()===409);
    writeFileSync(config,JSON.stringify([original]));
    const plan=verify.plan(details);
    const result=await verify.start(plan.id,{confirm:true});
    assert.equal(result.status,'passed',result.output);
    assert.match(result.output,/candidate passed offline/);
    assert.equal(verify.history(details.runId,commit).items[0].id,plan.id);
    await assert.rejects(()=>verify.start(plan.id,{confirm:true}),e=>e.getStatus()===409);
    chmodSync(config,0o644);
    assert.throws(()=>readProfiles(config),e=>e.getStatus()===503);
  }finally{
    verify.onModuleDestroy();
    if(oldDb===undefined)delete process.env.ASANA_DB_PATH;else process.env.ASANA_DB_PATH=oldDb;
    if(oldConfig===undefined)delete process.env.ASANA_TEST_PROFILES_JSON;else process.env.ASANA_TEST_PROFILES_JSON=oldConfig;
    rmSync(dir,{recursive:true,force:true});
  }
});
