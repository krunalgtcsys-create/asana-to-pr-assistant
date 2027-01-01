require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analyzeWithLocalModel } = require('../dist/module/tickets/local-analysis.js');

const ticket = { title: 'Demo', project: 'Sample', description: 'Optional survey', comments: 'Keep Skip' };
const draft = { requirements: ['Description: Optional survey'], questions: [], acceptanceCriteria: ['A visible Skip control is available.'],
  reply: 'Draft only', options: ['Low', 'Medium', 'High'].map((level) => ({level, includes: 'Review', excludes: 'Unknown', effort: level === 'Low' ? '3–5 engineering hours' : 'Not estimated', rationale: 'Includes verification; medium confidence.', replyDraft: 'Can you confirm which screen should show Skip?'})), selected: 'Low' };

test('local analysis is opt-in; sends only an authorized ticket to fixed loopback and validates the answer', async (t) => {
  let called = 0;
  const old = process.env.ASANA_OLLAMA_MODEL;
  t.after(() => { if (old === undefined) delete process.env.ASANA_OLLAMA_MODEL; else process.env.ASANA_OLLAMA_MODEL = old; });
  delete process.env.ASANA_OLLAMA_MODEL;
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url === 'http://127.0.0.1:11434/api/tags') {
      return Response.json({models:[{name:'local-model:latest',size:99999999},{name:'remote-model:latest',size:0,remote_host:'https://example.invalid'}]});
    }
    called++;
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    const request = JSON.parse(init.body);
    assert.equal(request.model, 'local-model:latest');
    assert.equal(request.stream, false);
    assert.deepEqual(JSON.parse(request.messages[1].content), ticket);
    return Response.json({message:{content:JSON.stringify(called === 1 ? draft : {wrong:'shape'})}});
  });
  assert.equal(await analyzeWithLocalModel(ticket), null);
  assert.equal(called, 0);
  process.env.ASANA_OLLAMA_MODEL = 'local-model:latest';
  const estimate = (await analyzeWithLocalModel(ticket)).scope;
  assert.equal(estimate.provenance.source, 'ollama');
  assert.deepEqual(estimate.options.map(o=>o.level),['Low','Medium','High']);
  assert.equal(estimate.options[0].effort,'3–5 engineering hours');
  assert.match(estimate.options[0].rationale,/verification/);
  assert.match(estimate.options[0].replyDraft,/confirm/);
  assert.match((await analyzeWithLocalModel(ticket)).warning, /editable template/);
  process.env.ASANA_OLLAMA_MODEL = 'remote-model:latest';
  assert.match((await analyzeWithLocalModel(ticket)).warning, /No ticket content was sent/);
  assert.equal(called, 2);
});
