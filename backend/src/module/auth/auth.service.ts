import { Injectable, OnModuleDestroy, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import jwt from 'jsonwebtoken';

type Kind = 'access' | 'refresh';
type Claims = { sub: string; sid: string; jti: string; kind: Kind; iat: number; exp: number };
const ACCESS_TTL = 900;
export const REFRESH_TTL = 7 * 86400;
const profileId = 'local-owner';
const issuer = 'asana-to-pr-assistant';
const audience = (kind: Kind) => 'asana-to-pr:' + kind;
const unauth = () => new UnauthorizedException('Sign-in is required or the session has expired.');
const badLogin = () => new UnauthorizedException('Email or password is incorrect.');
const validId = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s);
const seconds = () => Math.floor(Date.now() / 1000);

@Injectable()
export class AuthService implements OnModuleDestroy {
  private readonly db: DatabaseSync;
  private readonly secret: Buffer;
  private readonly email = (process.env.ASANA_OWNER_EMAIL ?? '').trim().toLowerCase();
  private readonly match = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/i.exec(process.env.ASANA_OWNER_PASSWORD_HASH ?? '');
  private failures: number[] = [];
  constructor() {
    const base = process.env.ASANA_DB_PATH ?? resolve(process.cwd(), '.data', 'tickets.sqlite');
    const auth = base === ':memory:' ? base : resolve(base) + '.auth';
    if (auth !== ':memory:') mkdirSync(dirname(auth), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(auth);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS auth_config(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS auth_sessions(id TEXT PRIMARY KEY, refresh_id TEXT NOT NULL, expires INTEGER NOT NULL, owner_email TEXT NOT NULL);
    `);
    const secretEnv = process.env.ASANA_JWT_SECRET;
    if (secretEnv && !/^(?:[a-f0-9]{2}){32,64}$/i.test(secretEnv)) {
      throw new Error('ASANA_JWT_SECRET must contain 32–64 bytes encoded as hexadecimal.');
    }
    if (secretEnv) this.secret = Buffer.from(secretEnv, 'hex');
    else {
      this.db.prepare('INSERT OR IGNORE INTO auth_config(key,value) VALUES(?,?)')
        .run('jwt_secret', randomBytes(32).toString('hex'));
      this.secret = Buffer.from((this.db.prepare('SELECT value FROM auth_config WHERE key=?').get('jwt_secret') as {value:string}).value, 'hex');
    }
    const ownerVersion = createHash('sha256').update(this.email).update('\0').update(this.match?.[0] ?? '').digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.db.prepare('SELECT value FROM auth_config WHERE key=?').get('owner_version') as { value: string } | undefined;
      if (old?.value !== ownerVersion) {
        this.db.prepare('DELETE FROM auth_sessions').run();
        this.db.prepare('INSERT OR REPLACE INTO auth_config(key,value) VALUES(?,?)').run('owner_version', ownerVersion);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  onModuleDestroy() { this.db.close(); }
  private token(kind: Kind, sid: string, jti: string, ttl: number) {
    return jwt.sign({ sid, kind }, this.secret, {
      algorithm: 'HS256', issuer, audience: audience(kind), subject: profileId, jwtid: jti, expiresIn: ttl,
    });
  }
  private parse(token: string, kind: Kind): Claims {
    if (!this.email || !this.match || !token || token.length > 2048) throw unauth();
    let data;
    try {
      data = jwt.verify(token, this.secret, {
        algorithms: ['HS256'], issuer, audience: audience(kind), subject: profileId,
      });
    } catch { throw unauth(); }
    if (typeof data === 'string' || data.kind !== kind || !validId(data.sid) || !validId(data.jti) ||
        !Number.isSafeInteger(data.exp) || !Number.isSafeInteger(data.iat) ||
        Number(data.exp) <= seconds() || Number(data.iat) > seconds() + 3) throw unauth();
    return data as Claims;
  }
  private credentials(sid: string, refreshId: string) {
    return { result: { accessToken: this.token('access', sid, randomUUID(), ACCESS_TTL),
      expiresIn: ACCESS_TTL, user: this.user() }, refreshToken: this.token('refresh', sid, refreshId, REFRESH_TTL) };
  }
  private user() { return { id: profileId, email: this.email }; }
  login(body: unknown) {
    if (!this.email || !this.match) {
      throw new ServiceUnavailableException('The owner account is not set up. Configure a local owner email and password hash first.');
    }
    this.failures = this.failures.filter(t => t > Date.now() - 60000);
    if (this.failures.length >= 10) throw new UnauthorizedException('Too many attempts. Wait one minute before retrying.');
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (typeof input.email !== 'string' || input.email.length > 254 ||
        typeof input.password !== 'string' || input.password.length > 512) {
      this.failures.push(Date.now()); throw badLogin();
    }
    const actual = scryptSync(input.password, Buffer.from(this.match[1], 'hex'), 64);
    if (!timingSafeEqual(actual, Buffer.from(this.match[2], 'hex')) || input.email.trim().toLowerCase() !== this.email) {
      this.failures.push(Date.now()); throw badLogin();
    }
    this.failures = [];
    const sid = randomUUID(), refreshId = randomUUID();
    this.db.prepare('DELETE FROM auth_sessions WHERE expires <= ? OR owner_email <> ?').run(seconds(), this.email);
    this.db.prepare('INSERT INTO auth_sessions(id,refresh_id,expires,owner_email) VALUES(?,?,?,?)')
      .run(sid, refreshId, seconds() + REFRESH_TTL, this.email);
    return this.credentials(sid, refreshId);
  }
  refresh(value: string) {
    const { sid, jti } = this.parse(value, 'refresh');
    const refreshId = randomUUID(), now = seconds();
    const update = this.db.prepare('UPDATE auth_sessions SET refresh_id=?, expires=? WHERE id=? AND refresh_id=? AND expires>? AND owner_email=?')
      .run(refreshId, now + REFRESH_TTL, sid, jti, now, this.email);
    if (Number(update.changes) !== 1) throw unauth();
    return this.credentials(sid, refreshId);
  }
  requireAccess(header: string | undefined) {
    if (!header?.startsWith('Bearer ')) throw unauth();
    const { sid } = this.parse(header.slice(7), 'access');
    if (!this.db.prepare('SELECT id FROM auth_sessions WHERE id=? AND expires>? AND owner_email=?')
      .get(sid, seconds(), this.email)) throw unauth();
    return this.user();
  }
  logout(value: string) {
    if (!value) return;
    let claims: Claims;
    try { claims = this.parse(value, 'refresh'); } catch { return; }
    this.db.prepare('DELETE FROM auth_sessions WHERE id=? AND refresh_id=? AND owner_email=?')
      .run(claims.sid, claims.jti, this.email);
  }
}
