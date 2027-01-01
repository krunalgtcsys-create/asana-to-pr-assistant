require('reflect-metadata');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {TicketsService}=require('../dist/module/tickets/tickets.service');
const {createDto}=require('../dist/module/tickets/dto/ticket.dto');
const {ReviewService}=require('../dist/module/review/review.module');
test('pasted email evidence stays local and is classified against the current approved revision',async ()=>{
  process.env.ASANA_DB_PATH=':memory:';
  const tickets=new TicketsService(), review=new ReviewService(tickets);
  try{
    let ticket=tickets.create(createDto({title:'Sample email',project:'Sample project',description:'Include optional Skip.',comments:'',
      sourceType:'email',attachmentNotes:[{name:'voice.wav',status:'unread',note:'No local transcription'}]}));
    assert.equal(ticket.sourceType,'email');
    assert.equal(ticket.attachmentNotes[0].status,'unread');
    assert.throws(()=>createDto({title:'Invalid',project:'P',description:'D',sourceType:'asana'}),e=>e.getStatus()===400);
    assert.throws(()=>review.feedback(ticket.id,{revision:1,kind:'bug',text:'Example',evidence:'Doc'}),e=>e.getStatus()===409);
    review.feedback(ticket.id,{revision:1,kind:'clarify',text:'Confirm the image.',evidence:'File on source email'});
    ticket=await tickets.analyze(ticket.id,ticket.revision);
    const scope={...ticket.scope,acceptanceCriteria:['Skip works'],options:ticket.scope.options.map(o=>o.level===ticket.scope.selected?{...o,includes:'Skip',effort:'1 day'}:o)};
    ticket=tickets.save(ticket.id,ticket.revision,scope);
    ticket=tickets.approve(ticket.id,ticket.revision);
    assert.throws(()=>review.closeout(ticket.id,{revision:1,actualMinutes:45,acceptanceEvidence:'QA note'}),e=>e.getStatus()===409);
    review.feedback(ticket.id,{revision:ticket.revision,kind:'bug',text:'Skip failed',evidence:'Reproduced on fixture.'});
    review.closeout(ticket.id,{revision:ticket.revision,actualMinutes:45,acceptanceEvidence:'QA note',lessons:'Check Skip first'});
    assert.throws(()=>review.closeout(ticket.id,{revision:ticket.revision,actualMinutes:60,acceptanceEvidence:'Second note'}),e=>e.getStatus()===409);
    assert.equal(review.get(ticket.id).feedback.length,2);
    assert.equal(review.get(ticket.id).closeouts[0].actualMinutes,45);
  }finally{review.onModuleDestroy();tickets.onModuleDestroy();}
});
