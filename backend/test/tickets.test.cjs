require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TicketsService } = require('../dist/module/tickets/tickets.service.js');
const { createDto, revisionDto, scopeDto } = require('../dist/module/tickets/dto/ticket.dto.js');
process.env.ASANA_DB_PATH = ':memory:';
const input = { title: 'DEMO-123', description: 'Show feedback after cancellation.', project: 'Sample', comments: 'Confirm Skip.' };

test('create -> local template -> edit -> approve -> export, then invalidate approval', async () => {
  const svc = new TicketsService();
  try {
    let ticket = svc.create(input);
    assert.equal(ticket.revision, 1);
    ticket = await svc.analyze(ticket.id, ticket.revision);
    assert.match(ticket.scope.requirements[0], /verbatim excerpt/);
    assert.match(svc.export(ticket.id), /\*\*Status:\*\* Draft/);
    const scope = { ...ticket.scope, acceptanceCriteria: ['Skip remains available.'] };
    scope.options[0] = { ...scope.options[0], includes: 'Optional feedback', effort: '1–2 days' };
    const edited = svc.save(ticket.id, ticket.revision, scope);
    const approved = svc.approve(ticket.id, edited.revision);
    assert.equal(approved.approvedRevision, approved.revision);
    assert.match(svc.export(ticket.id), /\*\*Status:\*\* Approved/);
    assert.doesNotMatch(svc.export(ticket.id), /Confirm Skip/);
    svc.save(ticket.id, approved.revision, { ...scope, reply: 'Edited internal reply' });
    assert.match(svc.export(ticket.id), /\*\*Status:\*\* Draft/);
    assert.doesNotMatch(svc.export(ticket.id), /Edited internal reply/);
    assert.throws(() => svc.approve(ticket.id, approved.revision), e => e.getStatus() === 409);
  } finally { svc.onModuleDestroy(); }
});

test('invalid inputs, missing tickets, incomplete approval, and duplicate analyses fail', async () => {
  const svc = new TicketsService();
  try {
    assert.throws(() => createDto({ ...input, title: '' }), e => e.getStatus() === 400);
    assert.throws(() => revisionDto({ revision: '1' }), e => e.getStatus() === 400);
    assert.throws(() => scopeDto({ scope: { options: [] } }), e => e.getStatus() === 400);
    assert.throws(() => svc.get('missing'), e => e.getStatus() === 404);
    let ticket = svc.create(input);
    assert.throws(() => svc.export(ticket.id), e => e.getStatus() === 409);
    ticket = await svc.analyze(ticket.id, ticket.revision);
    assert.throws(() => svc.approve(ticket.id, ticket.revision), e => e.getStatus() === 422);
    await assert.rejects(svc.analyze(ticket.id, ticket.revision), e => e.getStatus() === 409);
  } finally { svc.onModuleDestroy(); }
});

test('pagination applies page bounds and literal case-insensitive SQL filters', () => {
  const svc = new TicketsService();
  try {
    svc.create({ ...input, title: 'Alpha demo' });
    const match = svc.create({ ...input, title: 'Beta demo' });
    svc.create({ ...input, title: 'Gamma demo', project: 'Another' });
    const page = svc.list({ page: 2, pageSize: 1, q: 'sample' });
    assert.equal(page.total, 2);
    assert.equal(page.items.length, 1);
    assert.notEqual(page.items[0].id, match.id);
    assert.equal(svc.list({ page: 1, pageSize: 10, q: '%' }).total, 0);
  } finally { svc.onModuleDestroy(); }
});
