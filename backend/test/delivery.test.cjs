require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { TicketsService } = require('../dist/module/tickets/tickets.service.js');
const { DeliveryService } = require('../dist/module/delivery/delivery.service.js');
const { reviewedPatch } = require('../dist/module/delivery/delivery.dto.js');

const patch = 'diff --git a/example.txt b/example.txt\n--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n';
const git = (cwd, ...args) => execFileSync('/usr/bin/git', ['-c','core.hooksPath=/dev/null','-c','commit.gpgSign=false',...args], { cwd,encoding:'utf8' }).trim();
const invalid = e => e.getStatus() === 400;
const conflict = e => e.getStatus() === 409;

test('patch validator rejects credentials paths, mode changes and path escapes', () => {
  assert.deepEqual(reviewedPatch(patch).paths, ['example.txt']);
  assert.throws(() => reviewedPatch(patch.replaceAll('example.txt', '.env')), invalid);
  assert.throws(() => reviewedPatch(patch.replaceAll('example.txt', '../escaped')), invalid);
  assert.throws(() => reviewedPatch(patch.replace('--- a', 'new file mode 120000\n--- a')), invalid);
});

test('prepare an approved isolated candidate and preserve the synthetic source checkout', async t => {
  const dir = mkdtempSync(join(tmpdir(),'asana-delivery-fixture-'));
  const target = join(dir,'fixture source');
  const previous = {};
  for (const [key,value] of Object.entries({ASANA_DB_PATH:':memory:',ASANA_DELIVERY_CHECKOUTS:target,ASANA_DELIVERY_RUNS_DIR:join(dir,'runs')})) {
    previous[key] = process.env[key]; process.env[key] = value;
  }
  mkdirSync(target);
  t.after(() => {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(dir,{recursive:true,force:true});
  });
  git(target,'init','-b','main');
  writeFileSync(join(target,'example.txt'),'before\n');
  git(target,'add','example.txt');
  git(target,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Fixture setup');
  git(target,'remote','add','origin','https://github.com/example/fixture.git');
  const source = git(target,'rev-parse','HEAD');

  const tix = new TicketsService();
  const svc = new DeliveryService(tix);
  t.after(() => { svc.onModuleDestroy(); tix.onModuleDestroy(); });
  let created = tix.create({title:'Demo',project:'Fixture',description:'One line change.',comments:''});
  assert.throws(() => svc.estimate({ticketId:created.id,revision:created.revision,evidence:'Demo acceptance'}), conflict);
  created = await tix.analyze(created.id,created.revision);
  created.scope.acceptanceCriteria = ['Example line reads after.'];
  created.scope.options[0].includes = 'Example line';
  created.scope.options[0].effort = 'One hour';
  created = tix.save(created.id,created.revision,created.scope);
  created = tix.approve(created.id,created.revision);
  const ticketId = created.id, revision = created.revision;
  assert.throws(() => svc.mapping({ticketId,kind:'github',location:'https://github.com/example/wrong',checkout:target,ref:'main'}), conflict);
  const mapping = svc.mapping({ticketId,kind:'github',location:'https://github.com/example/fixture',checkout:target,ref:'main'});
  assert.equal(mapping.baseCommit,source);
  const estimate = svc.estimate({ticketId,revision,evidence:'Synthetic accepted estimate'});
  const run = svc.proposal({ticketId,mappingId:mapping.id,estimateId:estimate.id,revision,patch});
  assert.equal(run.status,'awaiting-build-approval');
  assert.equal(svc.run(run.id).patch,patch);
  assert.throws(() => svc.build(run.id,{revision,baseCommit:source,patchDigest:'wrong'}), conflict);
  const result = svc.build(run.id,{revision,baseCommit:source,patchDigest:run.patchDigest});
  assert.equal(result.status,'candidate-ready',result.failure);
  assert.match(result.diff,/\+after/);
  assert.match(result.verification,/tests not run/);
  assert.throws(() => svc.qa(run.id,{candidateCommit:'wrong',checks:[]}), conflict);
  assert.throws(() => svc.qa(run.id,{candidateCommit:result.candidateCommit,checks:[{name:'lint',status:'passed',evidence:''}]}), invalid);
  const qa = svc.qa(run.id,{candidateCommit:result.candidateCommit,checks:[
    {name:'lint',status:'passed',evidence:'Manual synthetic fixture verification'},
    {name:'e2e',status:'not-run'}
  ]});
  assert.equal(qa.qa.source,'operator-attested');
  assert.match(svc.artifact(run.id),/e2e: not-run/);
  assert.match(svc.artifact(run.id),/No remote branch push or draft pull request was verified/);
  assert.equal(git(target,'rev-parse','HEAD'),source);
  assert.equal(git(target,'status','--porcelain'),'');
  assert.equal(readFileSync(join(target,'example.txt'),'utf8'),'before\n');
  assert.equal(svc.list(ticketId).runs.length,1);
  tix.save(ticketId, revision, created.scope);
  assert.throws(() => svc.build(run.id,{revision,baseCommit:source,patchDigest:run.patchDigest}), conflict);
});
