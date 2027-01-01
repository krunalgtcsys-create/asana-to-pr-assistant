import assert from 'node:assert/strict';
const origin = process.env.SMOKE_ORIGIN ?? 'http://127.0.0.1:4320';
const email = process.env.SMOKE_EMAIL;
const password = process.env.SMOKE_PASSWORD;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
assert(email && password, 'Set credentials for a disposable smoke-test instance.');
let accessToken;
let refreshCookie;
async function request(path, { method = 'GET', body, authenticated = true, cookie, accepted } = {}) {
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (authenticated && accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(new URL('/api' + path, origin), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (accepted) assert(accepted.includes(res.status), `${method} ${path}: got ${res.status}, expected ${accepted}`);
  else assert(res.ok, `${method} ${path}: ${res.status} ${await res.clone().text()}`);
  return res;
}
const requestJson = async (path, options) => (await request(path, options)).json();
await request('/tickets', { authenticated: false, accepted: [401] });
await request('/auth/login', { method: 'POST', body: { email, password: `${password}wrong` }, accepted: [401] });
const login = await request('/auth/login', { method: 'POST', body: { email, password } });
const cookie = login.headers.getSetCookie().find(line => /HttpOnly/i.test(line));
assert(cookie && /SameSite=Strict/i.test(cookie), 'Expected HttpOnly SameSite=Strict refresh cookie');
refreshCookie = cookie.split(';')[0];
({ accessToken } = await login.json());
assert(accessToken);
assert((await requestJson('/auth/me')).email === email);

const marker = `smoke-${Date.now()}`;
let ticket;
for (let index = 0; index < 3; index++) {
  ticket = await requestJson('/tickets', { method: 'POST', body: {
    title: `${marker} ${index}`, project: 'Sample App',
    description: 'Offer optional feedback after cancellation. Leaving the form must not affect cancellation.',
    comments: 'Product asked for an explicit Skip option.'
  } });
}
const list = await requestJson(`/tickets?page=1&pageSize=2&q=${marker}`);
assert.equal(list.total, 3);
assert.equal(list.items.length, 2);
const pageTwo = await requestJson(`/tickets?page=2&pageSize=2&q=${marker}`);
assert.equal(pageTwo.items.length, 1);
assert(!list.items.some(x => x.id === pageTwo.items[0].id));
const id = ticket.id;
ticket = await requestJson(`/tickets/${id}/analyze`, { method: 'POST', body: { revision: ticket.revision } });
assert(ticket.scope && ticket.scope.options.length === 3);
await request(`/tickets/${id}/approve`, { method: 'POST', body: { revision: ticket.revision }, accepted: [422] });
const validScope = {
  ...ticket.scope,
  acceptanceCriteria: ['Skip does not prevent cancellation.'],
  options: ticket.scope.options.map(option => option.level === ticket.scope.selected ? {
    ...option, includes: 'Optional feedback on the existing cancellation path', effort: '1–2 engineering days'
  } : option)
};
ticket = await requestJson(`/tickets/${id}/scope`, { method: 'PUT', body: { revision: ticket.revision, scope: validScope } });
const beforeApproval = ticket.revision;
ticket = await requestJson(`/tickets/${id}/approve`, { method: 'POST', body: { revision: beforeApproval } });
assert.equal(ticket.approvedRevision, ticket.revision);
const exported = await request(`/tickets/${id}/export`);
assert.match(await exported.text(), /approved/i);
for (const [format,signature] of [['docx','PK'],['pdf','%PDF-']]) {
  const output = await request(`/documents/tickets/${id}/export?format=${format}`);
  assert.equal(Buffer.from(await output.arrayBuffer()).subarray(0, signature.length).toString(),signature);
}
const newScope = { ...ticket.scope, acceptanceCriteria: [...ticket.scope.acceptanceCriteria, 'Skip leaves cancellation complete.'] };
ticket = await requestJson(`/tickets/${id}/scope`, { method: 'PUT', body: { revision: ticket.revision, scope: newScope } });
assert(ticket.revision > beforeApproval);
assert.notEqual(ticket.approvedRevision, ticket.revision);
await request(`/tickets/${id}/approve`, { method: 'POST', body: { revision: beforeApproval }, accepted: [409] });

const refresh = await request('/auth/refresh', { method: 'POST', cookie: refreshCookie, authenticated: false });
const replacement = refresh.headers.getSetCookie().find(line => /HttpOnly/i.test(line))?.split(';')[0];
assert(replacement && replacement !== refreshCookie, 'Refresh token must rotate.');
await request('/auth/refresh', { method: 'POST', cookie: refreshCookie, authenticated: false, accepted: [401] });
({ accessToken } = await refresh.json());
await request('/auth/logout', { method: 'POST', cookie: replacement });
await request('/auth/refresh', { method: 'POST', cookie: replacement, authenticated: false, accepted: [401] });
console.log('PASS: auth, token rotation, real pagination/search, drafting, approval, export, stale revision guard, logout.');
