require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scryptSync } = require('node:crypto');
const { AuthService } = require('../dist/module/auth/auth.service.js');
process.env.ASANA_DB_PATH = ':memory:';
process.env.ASANA_OWNER_EMAIL = 'owner@example.test';
const pw = 'only-for-the-test-case';
const s = Buffer.alloc(16, 32);
process.env.ASANA_OWNER_PASSWORD_HASH = 'scrypt$' + s.toString('hex') + '$' + scryptSync(pw,s,64).toString('hex');
const unauthorized = e => e.getStatus() === 401;

test('JWT is required, authenticated, kind-separated, checked for tampering, rotated and revoked', () => {
  const auth = new AuthService();
  try {
    assert.throws(() => auth.login({email: 'owner@example.test', password: 'incorrect'}), unauthorized);
    assert.throws(() => auth.requireAccess(), unauthorized);
    const initial = auth.login({email: 'owner@example.test', password: pw});
    assert.equal(auth.requireAccess('Bearer ' + initial.result.accessToken).email, 'owner@example.test');
    assert.throws(() => auth.requireAccess('Bearer ' + initial.refreshToken), unauthorized);
    assert.throws(() => auth.requireAccess('Bearer ' + initial.result.accessToken + 'x'), unauthorized);
    assert.throws(() => auth.refresh(initial.result.accessToken), unauthorized);
    const rotated = auth.refresh(initial.refreshToken);
    assert.notEqual(initial.refreshToken, rotated.refreshToken);
    assert.throws(() => auth.refresh(initial.refreshToken), unauthorized);
    auth.logout(rotated.refreshToken);
    assert.throws(() => auth.refresh(rotated.refreshToken), unauthorized);
    assert.throws(() => auth.requireAccess('Bearer ' + rotated.result.accessToken), unauthorized);
  } finally { auth.onModuleDestroy(); }
});

test('expiry rejects access, permits refresh within its lifetime, then requires a new login', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T11:00:00Z') });
  const auth = new AuthService();
  try {
    const initial = auth.login({ email: 'owner@example.test', password: pw });
    t.mock.timers.tick((initial.result.expiresIn + 1) * 1000);
    assert.throws(() => auth.requireAccess('Bearer ' + initial.result.accessToken), unauthorized);
    const renewed = auth.refresh(initial.refreshToken);
    assert.equal(auth.requireAccess('Bearer ' + renewed.result.accessToken).id, 'local-owner');
    t.mock.timers.tick((7 * 24 * 60 * 60 + 1) * 1000);
    assert.throws(() => auth.refresh(renewed.refreshToken), unauthorized);
    assert.throws(() => auth.requireAccess('Bearer ' + renewed.result.accessToken), unauthorized);
  } finally { auth.onModuleDestroy(); }
});
