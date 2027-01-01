require('reflect-metadata');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {TicketsService}=require('../dist/module/tickets/tickets.service');
const {AsanaService}=require('../dist/module/asana/asana.service');
function mockResponse(data){return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});}
test('Asana previews and imports within a project, guards changes, sends only after confirmation, and never retries uncertain sends',async t=>{
  Object.assign(process.env,{ASANA_DB_PATH:':memory:',ASANA_PAT:'test-only',ASANA_ALLOWED_PROJECTS:'100',ASANA_ALLOW_WRITE:'false'});
  const tickets=new TicketsService(), service=new AsanaService(tickets);
  t.after(()=>{service.onModuleDestroy();tickets.onModuleDestroy();});
  let description='Initial description', outbound=0, failWrite=false;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://app.asana.com');
    if(init.method==='POST'){
      outbound++;
      assert.equal(JSON.parse(init.body).data.text,failWrite?'Second approved draft':'Explicit reply');
      if(failWrite) throw new Error('test timeout after write');
      return mockResponse({data:{gid:'800'}});
    }
    const taskId=url.pathname.split('/')[4];
    if(url.pathname.endsWith('/stories'))return mockResponse({data:[{gid:'700',resource_subtype:'comment_added',text:'Client note'}]});
    return mockResponse({data:{gid:taskId,name:'An example ticket',notes:description,projects:[{gid:taskId==='901'?'900':'100',name:'Sandbox'}]}});
  });
  await assert.rejects(service.preview('901'),x=>x.getStatus()===403);
  assert.throws(()=>service.import('200','not-a-preview'),x=>x.getStatus()===409);
  const first=await service.preview('200');
  let ticket=service.import('200',first.previewId);
  const another=await service.preview('200');
  assert.equal(service.import('200',another.previewId).id,ticket.id);
  const draft=service.draft(ticket.id,ticket.revision,'Explicit reply');
  assert.equal(draft.status,'draft');
  assert.equal(outbound,0);
  await assert.rejects(service.send(draft.id,ticket.revision),x=>x.getStatus()===503);
  process.env.ASANA_ALLOW_WRITE='true';
  description='Updated approved material';
  await assert.rejects(service.send(draft.id,ticket.revision),x=>x.getStatus()===409);
  assert.equal(outbound,0);
  const preview=await service.preview('200');
  ticket=service.sync(ticket.id,ticket.revision,preview.previewId);
  assert.equal(ticket.description,description);
  await assert.rejects(service.send(draft.id,draft.revision),x=>x.getStatus()===409);
  const reviewed=service.draft(ticket.id,ticket.revision,'Explicit reply');
  assert.equal((await service.send(reviewed.id,ticket.revision)).status,'sent');
  assert.equal((await service.send(reviewed.id,ticket.revision)).remoteId,'800');
  assert.equal(outbound,1);
  const uncertain=service.draft(ticket.id,ticket.revision,'Second approved draft');
  failWrite=true;
  await assert.rejects(service.send(uncertain.id,ticket.revision),x=>x.getStatus()===503);
  await assert.rejects(service.send(uncertain.id,ticket.revision),x=>x.getStatus()===409);
  assert.equal(outbound,2);
});
