require('reflect-metadata');
const { test }=require('node:test');
const assert=require('node:assert/strict');
const {verifyGithubBranch}=require('../dist/module/github/github.module.js');
test('online GitHub preview reads only the exact configured repository and branch', async t=>{
  process.env.ASANA_GITHUB_REPOS='example/workspace';
  delete process.env.ASANA_GITHUB_TOKEN;
  const stub=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.method,undefined);
    assert.equal(init.headers.Authorization,undefined);
    assert.equal(init.redirect,'error');
    if(url.endsWith('/branches/main'))return Response.json({name:'main',commit:{sha:'c'.repeat(40)}});
    assert.equal(url,'https://api.github.com/repos/example/workspace');
    return Response.json({full_name:'Example/Workspace',private:false});
  });
  await assert.rejects(verifyGithubBranch({url:'https://github.com/example/wrong',branch:'main'}),x=>x.getStatus()===403);
  assert.equal(stub.mock.callCount(),0);
  const result=await verifyGithubBranch({url:'https://github.com/Example/Workspace.git',branch:'main'});
  assert.equal(result.baseCommit,'c'.repeat(40));
  assert.equal(stub.mock.callCount(),2);
});
