import { ConflictException, Injectable, NotFoundException, OnModuleDestroy, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CreateTicket, Ticket, Scope, SourceType, AttachmentNote, levels } from './dto/ticket.dto';
import { analyzeWithLocalModel } from './local-analysis';

type DbTicket = Omit<Ticket, 'scope' | 'approvedRevision' | 'createdAt' | 'updatedAt' | 'sourceType' | 'attachmentNotes'> &
  { scope: string | null; approved_revision: number | null; created_at: string; updated_at: string };

@Injectable()
export class TicketsService implements OnModuleDestroy {
  private readonly db: DatabaseSync;
  constructor() {
    const file = process.env.ASANA_DB_PATH ?? resolve(process.cwd(), '.data', 'tickets.sqlite');
    if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS tickets (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT NOT NULL,
        description TEXT NOT NULL, comments TEXT NOT NULL, revision INTEGER NOT NULL,
        scope TEXT, approved_revision INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ticket_intake (
        ticket_id TEXT PRIMARY KEY REFERENCES tickets(id),
        source_type TEXT NOT NULL,
        attachment_notes TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS asana_ticket_links (
        task_id TEXT PRIMARY KEY,
        ticket_id TEXT NOT NULL UNIQUE REFERENCES tickets(id),
        source_url TEXT NOT NULL,
        fingerprint TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scope_revisions (
        ticket_id TEXT NOT NULL REFERENCES tickets(id), revision INTEGER NOT NULL,
        snapshot TEXT NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(ticket_id, revision)
      );
      CREATE TABLE IF NOT EXISTS ticket_events (
        id INTEGER PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id),
        revision INTEGER NOT NULL, action TEXT NOT NULL, recorded_at TEXT NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS no_scope_revision_edit BEFORE UPDATE ON scope_revisions
        BEGIN SELECT RAISE(ABORT, 'Scope revisions are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS no_scope_revision_delete BEFORE DELETE ON scope_revisions
        BEGIN SELECT RAISE(ABORT, 'Scope revisions are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS no_audit_edit BEFORE UPDATE ON ticket_events
        BEGIN SELECT RAISE(ABORT, 'Audit events are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS no_audit_delete BEFORE DELETE ON ticket_events
        BEGIN SELECT RAISE(ABORT, 'Audit events are immutable'); END;
    `);
  }
  onModuleDestroy() { this.db.close(); }

  private tx<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private map(row: DbTicket): Ticket {
    const { approved_revision, created_at, updated_at, scope, ...rest } = row;
    const intake = this.db.prepare('SELECT source_type,attachment_notes FROM ticket_intake WHERE ticket_id=?').get(row.id) as {source_type:SourceType;attachment_notes:string}|undefined;
    return { ...rest, sourceType:intake?.source_type??'manual', attachmentNotes:intake?JSON.parse(intake.attachment_notes) as AttachmentNote[]:[], approvedRevision: approved_revision, createdAt: created_at,
      updatedAt: updated_at, scope: scope ? JSON.parse(scope) as Scope : null };
  }
  list({ page, pageSize, q }: {page: number; pageSize: number; q: string}) {
    const filter = 'WHERE instr(lower(title), lower(?)) > 0 OR instr(lower(project), lower(?)) > 0';
    const args = [q, q];
    const total = (this.db.prepare('SELECT COUNT(*) AS count FROM tickets ' + filter).get(...args) as {count:number}).count;
    const items = (this.db.prepare('SELECT * FROM tickets ' + filter + ' ORDER BY updated_at DESC, rowid DESC LIMIT ? OFFSET ?')
      .all(...args, pageSize, (page - 1) * pageSize) as DbTicket[]).map((row) => this.map(row));
    return { items, total, page, pageSize };
  }
  get(id: string) {
    const row = this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as DbTicket | undefined;
    if (!row) throw new NotFoundException('Ticket not found.');
    return this.map(row);
  }
  private expected(id: string, revision: number) {
    const ticket = this.get(id);
    if (ticket.revision !== revision) throw new ConflictException('The ticket changed. Reload it before continuing.');
    return ticket;
  }
  private event(ticket: Ticket, action: string) {
    this.db.prepare('INSERT INTO ticket_events(ticket_id, revision, action, recorded_at) VALUES (?, ?, ?, ?)')
      .run(ticket.id, ticket.revision, action, new Date().toISOString());
  }
  private snapshot(ticket: Ticket) {
    this.db.prepare('INSERT INTO scope_revisions(ticket_id, revision, snapshot, recorded_at) VALUES (?, ?, ?, ?)')
      .run(ticket.id, ticket.revision, JSON.stringify(ticket), ticket.updatedAt);
  }
  create(input: CreateTicket) {
    const id = randomUUID(), now = new Date().toISOString();
    return this.tx(() => {
      this.db.prepare(`INSERT INTO tickets(id,title,project,description,comments,revision,created_at,updated_at)
        VALUES(?,?,?,?,?,1,?,?)`).run(id, input.title, input.project, input.description, input.comments, now, now);
      this.db.prepare('INSERT INTO ticket_intake(ticket_id,source_type,attachment_notes) VALUES(?,?,?)')
        .run(id,input.sourceType??'manual',JSON.stringify(input.attachmentNotes??[]));
      const ticket = this.get(id);
      this.snapshot(ticket);
      this.event(ticket, 'ticket.created');
      return ticket;
    });
  }
  asanaLink(id: string) {
    const row = this.db.prepare('SELECT task_id, source_url, fingerprint FROM asana_ticket_links WHERE ticket_id=?').get(id) as {task_id:string; source_url:string; fingerprint:string} | undefined;
    return row ? {taskId: row.task_id, sourceUrl: row.source_url, fingerprint: row.fingerprint} : null;
  }
  importAsana(taskId: string, sourceUrl: string, fingerprint: string, input: CreateTicket) {
    return this.tx(() => {
      const old = this.db.prepare('SELECT ticket_id FROM asana_ticket_links WHERE task_id=?').get(taskId) as {ticket_id:string}|undefined;
      if (old) return this.get(old.ticket_id);
      const id = randomUUID(), now = new Date().toISOString();
      this.db.prepare('INSERT INTO tickets(id,title,project,description,comments,revision,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)')
        .run(id, input.title, input.project, input.description, input.comments, now, now);
      this.db.prepare('INSERT INTO ticket_intake(ticket_id,source_type,attachment_notes) VALUES(?,?,?)').run(id,'asana','[]');
      this.db.prepare('INSERT INTO asana_ticket_links(task_id,ticket_id,source_url,fingerprint) VALUES(?,?,?,?)').run(taskId,id,sourceUrl,fingerprint);
      const ticket = this.get(id);
      this.snapshot(ticket);
      this.event(ticket, 'asana.imported');
      return ticket;
    });
  }
  syncAsana(id: string, revision: number, fingerprint: string, input: CreateTicket) {
    return this.tx(() => {
      const ticket = this.expected(id, revision);
      const link = this.asanaLink(id);
      if (!link) throw new NotFoundException('No Asana task is linked.');
      if (link.fingerprint === fingerprint) return ticket;
      const now = new Date().toISOString();
      this.db.prepare('UPDATE tickets SET title=?,project=?,description=?,comments=?,revision=revision+1,updated_at=? WHERE id=?')
        .run(input.title,input.project,input.description,input.comments,now,id);
      this.db.prepare('UPDATE asana_ticket_links SET fingerprint=? WHERE ticket_id=?').run(fingerprint,id);
      const next = this.get(id);
      this.snapshot(next);
      this.event(next, 'asana.source_changed');
      return next;
    });
  }
  async analyze(id: string, revision: number) {
    const ticket = this.expected(id, revision);
    if (ticket.scope) throw new ConflictException('A scope already exists. Edit it rather than overwriting the draft.');
    const model = await analyzeWithLocalModel(ticket);
    if (model && 'scope' in model) return this.writeScope(id, revision, model.scope, 'scope.ollama_generated');
    const preview = ticket.description.split(/\r?\n/).filter((line) => line.trim()).slice(0, 10)
      .map((line) => `Ticket description (verbatim excerpt): ${line.trim().slice(0, 1600)}`);
    const result: Scope = {
      requirements: preview,
      questions: [ticket.comments
        ? 'Do any comments change or contradict the original description? Confirm before approval.'
        : 'What scenarios and exclusions should this scope cover?'],
      acceptanceCriteria: [],
      reply: 'Local template draft (not AI-generated): Thanks for the details. We are reviewing the request and will confirm scope, acceptance criteria, and an estimate before implementation.',
      options: levels.map((level) => ({ level, includes: '', excludes: '', effort: 'Not estimated', rationale: 'Add your own range and assumptions. This local template has not generated an AI estimate.' })),
      selected: 'Low',
      provenance: {source: 'local-template', ...(model && 'warning' in model ? {warning: model.warning} : {})}
    };
    return this.writeScope(id, revision, result, 'scope.template_generated');
  }
  save(id: string, revision: number, scope: Scope) {
    return this.writeScope(id, revision, { ...scope, provenance: {source: 'reviewer-edited'} }, 'scope.saved');
  }
  private writeScope(id: string, revision: number, scope: Scope, action: string) {
    return this.tx(() => {
      this.expected(id, revision);
      this.db.prepare('UPDATE tickets SET scope = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(scope), new Date().toISOString(), id);
      const ticket = this.get(id);
      this.snapshot(ticket);
      this.event(ticket, action);
      return ticket;
    });
  }
  approve(id: string, revision: number) {
    return this.tx(() => {
      const ticket = this.expected(id, revision);
      const scope = ticket.scope;
      const selected = scope?.options.find((o) => o.level === scope.selected);
      if (!scope || !scope.requirements.length || !scope.acceptanceCriteria.length || !selected?.includes ||
          !selected.effort || selected.effort === 'Not estimated') {
        throw new UnprocessableEntityException('Add requirements, acceptance criteria, inclusions, and an effort estimate for the selected option before approving.');
      }
      if (ticket.approvedRevision === revision) return ticket;
      this.db.prepare('UPDATE tickets SET approved_revision = ?, updated_at = ? WHERE id = ?')
        .run(revision, new Date().toISOString(), id);
      const approved = this.get(id);
      this.event(approved, 'scope.approved');
      return approved;
    });
  }
  export(id: string) {
    const ticket = this.get(id);
    if (!ticket.scope) throw new ConflictException('Create and review a scope before exporting.');
    const approved = ticket.revision === ticket.approvedRevision;
    const snapshot = approved ? this.db.prepare('SELECT snapshot FROM scope_revisions WHERE ticket_id = ? AND revision = ?')
      .get(id, ticket.revision) as {snapshot: string} | undefined : undefined;
    if (approved && !snapshot) throw new ConflictException('The approved scope snapshot is unavailable.');
    const scope = snapshot ? (JSON.parse(snapshot.snapshot) as Ticket).scope! : ticket.scope;
    const selected = scope.options.find((o) => o.level === scope.selected)!;
    const safe = (value: string) => value.replace(/[\0\r\n]+/g, ' ').replace(/[<>&]/g, (x) => ({'<':'&lt;','>':'&gt;','&':'&amp;'}[x] ?? x));
    const rows = (values: string[]) => values.map((v) => '- ' + safe(v)).join('\n') || '- None recorded';
    return [
      '# ' + safe(ticket.title), '**Status:** ' + (approved ? 'Approved' : 'Draft') + ' | **Revision:** ' + ticket.revision,
      '**Project:** ' + safe(ticket.project), '## Requirements\n' + rows(scope.requirements),
      '## Open questions\n' + rows(scope.questions), '## Acceptance criteria\n' + rows(scope.acceptanceCriteria),
      '## Selected estimate: ' + ({ Low: 'AI Estimate option', Medium: 'Medium', High: 'Higher' }[selected.level]) +
        '\n- Basis: ' + (scope.provenance?.source === 'ollama' ? 'Local AI draft' : scope.provenance?.source === 'reviewer-edited' ? 'Reviewer-edited scope' : 'Local template; no AI estimate generated') +
        '\n- Includes: ' + safe(selected.includes || 'Not set') +
        '\n- Excludes: ' + safe(selected.excludes || 'Not set') + '\n- Effort: ' + safe(selected.effort || 'Not estimated') + (selected.rationale ? '\n- Rationale and assumptions: ' + safe(selected.rationale) : '')
    ].join('\n\n') + '\n';
  }
}
