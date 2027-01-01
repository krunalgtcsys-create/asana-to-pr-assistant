import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TicketsService } from '../tickets/tickets.service';
import { branchRef, githubUrl, input, integer, reviewedPatch, text } from './delivery.dto';
import { allowedCheckout, assertRegularPatchTargets, baseCommit, git } from './delivery.git';
import { getWriteSettings } from './github-publication';
import { PublicationLedger } from './publication-ledger';

type Mapping = { id: string; ticketId: string; kind: 'local' | 'github'; location: string; checkout: string; ref: string; baseCommit: string; createdAt: string };
type Estimate = { id: string; ticketId: string; revision: number; evidence: string; source: 'operator-attested'; createdAt: string };
type QaCheck = { name: string; status: 'passed'|'failed'|'blocked'|'not-run'; evidence: string };
type QaRecord = { candidateCommit: string; source: 'operator-attested'; checks: QaCheck[]; recordedAt: string };
type Run = { id: string; ticketId: string; mappingId: string; estimateId: string; revision: number; baseCommit: string;
  patchDigest: string; paths: string[]; status: 'awaiting-build-approval'|'candidate-ready'|'failed'; createdAt: string;
  branch?: string; candidateCommit?: string; diff?: string; verification?: string; failure?: string; approvedAt?: string; qa?: QaRecord };

const now = () => new Date().toISOString();
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

@Injectable()
export class DeliveryService implements OnModuleDestroy {
  private readonly db: DatabaseSync;
  private readonly runDir: string;
  private readonly publications: PublicationLedger;
  constructor(@Inject(TicketsService) private readonly tickets: TicketsService) {
    const base = process.env.ASANA_DB_PATH ?? resolve(process.cwd(), '.data', 'tickets.sqlite');
    const db = base === ':memory:' ? base : resolve(base) + '.delivery.sqlite';
    this.runDir = resolve(process.env.ASANA_DELIVERY_RUNS_DIR ?? resolve(dirname(resolve(base)), 'delivery-runs'));
    if (db !== ':memory:') mkdirSync(dirname(db), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(db);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS delivery_rows (
        id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, kind TEXT NOT NULL,
        payload TEXT NOT NULL, patch TEXT, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS delivery_ticket_idx ON delivery_rows(ticket_id, kind);
      CREATE TABLE IF NOT EXISTS delivery_candidates (
        run_id TEXT PRIMARY KEY, checkout TEXT NOT NULL, candidate_commit TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS delivery_events(
        seq INTEGER PRIMARY KEY, ref_id TEXT NOT NULL, event TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS no_delivery_event_update BEFORE UPDATE ON delivery_events
        BEGIN SELECT RAISE(ABORT, 'Delivery events are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS no_delivery_event_delete BEFORE DELETE ON delivery_events
        BEGIN SELECT RAISE(ABORT, 'Delivery events are immutable'); END;
    `);
    this.publications = new PublicationLedger(this.db,this.runDir,
      (id,commit) => this.publicationContext(id,commit),
      (id,name,payload) => this.event(id,name,payload));
  }
  onModuleDestroy() { this.db.close(); }
  private store(kind: 'mapping'|'estimate'|'run', value: Mapping|Estimate|Run, patch: string|null = null) {
    this.db.prepare('INSERT INTO delivery_rows(id,ticket_id,kind,payload,patch,created_at) VALUES(?,?,?,?,?,?)')
      .run(value.id, value.ticketId, kind, JSON.stringify(value), patch, value.createdAt);
  }
  private read<T>(kind: 'mapping'|'estimate'|'run', value: string): T {
    const row = this.db.prepare('SELECT payload FROM delivery_rows WHERE id=? AND kind=?').get(value, kind) as {payload:string}|undefined;
    if (!row) throw new NotFoundException(`Delivery ${kind} not found.`);
    return JSON.parse(row.payload) as T;
  }
  private event(id: string, name: string, payload: object) {
    this.db.prepare('INSERT INTO delivery_events(ref_id,event,payload,created_at) VALUES(?,?,?,?)')
      .run(id, name, JSON.stringify(payload), now());
  }
  private approved(ticketId: string, revision: number) {
    const ticket = this.tickets.get(ticketId);
    if (ticket.revision !== revision || ticket.approvedRevision !== revision) {
      throw new ConflictException('Approve the current scope revision before using this delivery action.');
    }
    return ticket;
  }
  list(id: unknown) {
    const ticketId = text(id, 'ticket ID');
    this.tickets.get(ticketId);
    const select = <T>(kind: string): T[] => this.db.prepare(
      'SELECT payload FROM delivery_rows WHERE ticket_id=? AND kind=? ORDER BY rowid DESC LIMIT 100')
      .all(ticketId, kind).map(row => JSON.parse(String(row.payload)) as T);
    const publication = getWriteSettings();
    return { mappings: select<Mapping>('mapping'), estimates: select<Estimate>('estimate'), runs: select<Run>('run').map(({diff: _diff, ...run}) => run),
      publishing: { available: publication.enabled,
        allowedRepositories: publication.enabled ? publication.allowed : [],
        reason: publication.enabled ? 'Publication applies only to an approved, QA-verified candidate and an allowlisted private repository.'
          : 'Remote publishing is disabled. Configure explicit allowlist, fine-grained token and write opt-in.' } };
  }
  mapping(body: unknown) {
    const data = input(body);
    const ticketId = text(data.ticketId, 'ticket ID');
    this.tickets.get(ticketId);
    if (data.kind !== 'local' && data.kind !== 'github') throw new BadRequestException('Choose local or GitHub mapping.');
    const ref = branchRef(data.ref ?? 'main');
    const checkout = allowedCheckout(text(data.kind === 'local' ? data.location : data.checkout, 'checkout path', 1000));
    const location = data.kind === 'github' ? githubUrl(data.location) : checkout;
    if (data.kind === 'github') {
      let canonical = '';
      try {
        const origin = git(['remote','get-url','origin'], checkout).trim();
        // Match a common SSH origin without initiating a connection.
        const ssh = /^git@github\.com:([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)$/.exec(origin);
        canonical = githubUrl(ssh ? 'https://github.com/' + ssh[1] : origin);
      } catch { throw new ConflictException('The checkout does not have a matching GitHub origin.'); }
      if (canonical !== location) throw new ConflictException('The checkout origin does not match the selected GitHub repository.');
    }
    const value: Mapping = { id: randomUUID(), ticketId, kind: data.kind, checkout, location, ref,
      baseCommit: baseCommit(checkout, ref), createdAt: now() };
    this.store('mapping', value);
    this.event(value.id, 'mapping.pinned', {kind: value.kind, ref, baseCommit: value.baseCommit});
    return value;
  }
  estimate(body: unknown) {
    const data = input(body), ticketId = text(data.ticketId, 'ticket ID'), revision = integer(data.revision, 'revision');
    this.approved(ticketId, revision);
    const evidence = text(data.evidence, 'client acceptance evidence', 1500);
    const value: Estimate = {id: randomUUID(), ticketId, revision, evidence, source: 'operator-attested', createdAt: now()};
    this.store('estimate', value);
    this.event(value.id, 'estimate.acceptance_attested', { ticketId, revision });
    return value;
  }
  proposal(body: unknown) {
    const data = input(body), ticketId = text(data.ticketId, 'ticket ID'), revision = integer(data.revision, 'revision');
    this.approved(ticketId, revision);
    const mapping = this.read<Mapping>('mapping', text(data.mappingId, 'mapping ID'));
    const estimate = this.read<Estimate>('estimate', text(data.estimateId, 'estimate acceptance ID'));
    if (mapping.ticketId !== ticketId || estimate.ticketId !== ticketId || estimate.revision !== revision) {
      throw new ConflictException('The chosen mapping and accepted estimate must belong to this ticket and revision.');
    }
    const patch = reviewedPatch(data.patch);
    const value: Run = { id: randomUUID(), ticketId, mappingId: mapping.id, estimateId: estimate.id, revision,
      baseCommit: mapping.baseCommit, patchDigest: digest(patch.content), paths: patch.paths,
      status: 'awaiting-build-approval', createdAt: now() };
    this.store('run', value, patch.content);
    this.event(value.id, 'build.proposed', { revision, baseCommit: value.baseCommit, patchDigest: value.patchDigest });
    return value;
  }
  run(id: string) {
    const run = this.read<Run>('run', id);
    return run.status === 'awaiting-build-approval' ? { ...run, patch: this.patch(id) } : run;
  }
  patch(id: string) {
    const run = this.read<Run>('run', id);
    const row = this.db.prepare('SELECT patch FROM delivery_rows WHERE id=?').get(id) as {patch:string};
    if (digest(row.patch) !== run.patchDigest) throw new ConflictException('Stored patch no longer matches the review.');
    return row.patch;
  }
  qa(id: string, body: unknown) {
    const run = this.read<Run>('run', id);
    const data = input(body);
    this.approved(run.ticketId, run.revision);
    if (run.status !== 'candidate-ready' || data.candidateCommit !== run.candidateCommit)
      throw new ConflictException('QA must identify the exact ready candidate commit.');
    if (!Array.isArray(data.checks) || !data.checks.length || data.checks.length > 20)
      throw new BadRequestException('Provide one to twenty QA checks.');
    const checks: QaCheck[] = data.checks.map(item => {
      const itemData = input(item);
      const status = itemData.status;
      if (status !== 'passed' && status !== 'failed' && status !== 'blocked' && status !== 'not-run')
        throw new BadRequestException('Choose a supported check status.');
      return { name: text(itemData.name, 'check name', 120), status,
        evidence: status === 'not-run' && (itemData.evidence === undefined || itemData.evidence === '')
          ? '' : text(itemData.evidence, 'check evidence', 1500) };
    });
    if (new Set(checks.map(check => check.name.toLowerCase())).size !== checks.length)
      throw new BadRequestException('Check names must be unique.');
    const qa: QaRecord = { candidateCommit: run.candidateCommit!, source: 'operator-attested', checks, recordedAt: now() };
    const updated = { ...run, qa };
    this.update(updated);
    this.event(id,'qa.attested',qa);
    return updated;
  }
  artifact(id: string) {
    const run = this.read<Run>('run', id);
    if (run.status !== 'candidate-ready' || !run.candidateCommit) throw new ConflictException('Build an isolated candidate before downloading a QA artifact.');
    const ticket = this.tickets.get(run.ticketId);
    const current = ticket.revision === run.revision && ticket.approvedRevision === run.revision;
    const safe = (value: string) => value.replace(/[\r\n]+/g, ' ').replace(/[<>&]/g, (x) => ({'<':'&lt;','>':'&gt;','&':'&amp;'}[x] ?? x));
    return ['# Local QA handoff',
      '- Scope revision: ' + run.revision + (current ? ' (current approved scope)' : ' (historical; current scope changed)'),
      '- Pinned base: ' + run.baseCommit, '- Candidate: ' + run.candidateCommit,
      '- Patch fingerprint: ' + run.patchDigest,
      '## Verified by the application', run.verification ?? 'None.',
      '## Operator-attested checks', ...(run.qa ? run.qa.checks.map(check =>
        '- ' + safe(check.name) + ': ' + check.status + (check.evidence ? ' — ' + safe(check.evidence) : '')
      ) : ['No operator checks recorded.']),
      '## Publication', ...(this.publications.list(id).filter(item=>item.status==='published').map(item=>
        'Verified draft PR: ' + item.pullUrl + ' (' + safe(item.branch) + ')'
      ).concat(this.publications.list(id).some(item=>item.status==='published') ? [] : [
        this.publications.list(id).some(item=>item.branchSha) ? 'Feature branch was recorded, but no draft pull request was verified.'
          : 'No remote branch push or draft pull request was verified.'
      ]))
    ].join('\n') + '\n';
  }
  candidateForVerification(runId: string, candidateCommit: string) {
    const run = this.read<Run>('run',runId);
    this.approved(run.ticketId,run.revision);
    if (run.status !== 'candidate-ready' || run.candidateCommit !== candidateCommit)
      throw new ConflictException('The candidate commit does not match a ready delivery run.');
    const row = this.db.prepare('SELECT checkout,candidate_commit FROM delivery_candidates WHERE run_id=?').get(runId) as
      {checkout:string; candidate_commit:string}|undefined;
    if (!row || row.candidate_commit !== candidateCommit) throw new ConflictException('Rebuild a new candidate to capture its private checkout for verification.');
    try {
      const canonical = realpathSync(row.checkout);
      const within = relative(realpathSync(this.runDir),canonical);
      if (!/^candidate-[A-Za-z0-9_-]+[/\\]checkout$/.test(within) || lstatSync(resolve(canonical,'.git')).isSymbolicLink() ||
          git(['rev-parse','--verify','HEAD'],canonical).trim() !== candidateCommit ||
          git(['status','--porcelain','--untracked-files=all'],canonical).trim())
        throw new Error('Candidate mismatch');
      const mapping = this.read<Mapping>('mapping',run.mappingId);
      return { checkout:canonical,sourceCheckout:mapping.checkout,revision:run.revision,candidateCommit,ticketId:run.ticketId };
    } catch { throw new ConflictException('Private candidate checkout is missing, changed, or not clean. Rebuild a fresh candidate.'); }
  }
  private publicationContext(runId: string, commit: string) {
    const where = this.candidateForVerification(runId, commit);
    const run = this.read<Run>('run',runId);
    const mapping = this.read<Mapping>('mapping',run.mappingId);
    if (mapping.kind !== 'github') throw new ConflictException('Map the candidate to its verified GitHub checkout before publication.');
    const required = (process.env.ASANA_GITHUB_REQUIRED_CHECKS ?? 'Tests').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
    const qa = run.qa;
    if (!qa || qa.candidateCommit !== commit || !qa.checks.length || !required.length ||
        qa.checks.some(x=>x.status!=='passed'||!x.evidence.trim()) ||
        required.some(name=>!qa.checks.some(x=>x.name.toLowerCase()===name)))
      throw new ConflictException('Record the required passing QA checks with evidence for this exact candidate before publication.');
    return { ...where,baseCommit:run.baseCommit,baseBranch:mapping.ref,repository:mapping.location.slice('https://github.com/'.length),
      qaDigest:digest(JSON.stringify({qa,required})) };
  }
  publicationList(runId: string) { this.read<Run>('run',runId); return this.publications.list(runId); }
  publicationPreview(runId: string, body: unknown) { return this.publications.preview(runId,body); }
  publicationConfirm(runId: string,id: string,body: unknown) { return this.publications.confirm(runId,id,body); }
  private update(run: Run) {
    this.db.prepare("UPDATE delivery_rows SET payload=? WHERE id=? AND kind='run'").run(JSON.stringify(run), run.id);
  }
  build(id: string, body: unknown) {
    const data = input(body), run = this.read<Run>('run', id);
    const revision = integer(data.revision, 'revision');
    if (revision !== run.revision || data.baseCommit !== run.baseCommit || data.patchDigest !== run.patchDigest) {
      throw new ConflictException('Approval does not match the proposed scope revision, base commit, and patch.');
    }
    this.approved(run.ticketId, revision);
    if (run.status === 'candidate-ready') return run;
    if (run.status !== 'awaiting-build-approval') throw new ConflictException('Create a new proposal for another attempt.');
    const mapping = this.read<Mapping>('mapping', run.mappingId);
    const checkout = allowedCheckout(mapping.checkout);
    if (baseCommit(checkout, mapping.ref) !== run.baseCommit) throw new ConflictException('The mapped branch changed. Create a fresh mapping and proposal.');
    const patch = reviewedPatch(this.patch(id));
    if (digest(patch.content) !== run.patchDigest) throw new ConflictException('Stored patch no longer matches approved content.');
    mkdirSync(this.runDir, { recursive: true, mode: 0o700 });
    const sandbox = mkdtempSync(resolve(this.runDir, 'candidate-'));
    const destination = resolve(sandbox, 'checkout');
    const approvedAt = now();
    this.event(id, 'build.approved', { revision, baseCommit: run.baseCommit, patchDigest: run.patchDigest, approvedAt });
    try {
      // No repository scripts, dependency installation, hooks, submodules or network.
      git(['clone', '--no-local','--no-hardlinks','--no-checkout','--no-tags','--single-branch',
        '--branch', mapping.ref, '--', checkout, destination], sandbox);
      const clonedBase = git(['rev-parse','--verify', 'refs/remotes/origin/' + mapping.ref + '^{commit}'], destination).trim();
      if (clonedBase !== run.baseCommit) throw new ConflictException('The pinned base changed during the clone.');
      const branch = 'candidate/' + id.slice(0, 12);
      git(['checkout','--no-track','-b',branch,run.baseCommit], destination);
      assertRegularPatchTargets(destination, patch.paths);
      git(['apply','--index','--check','-'], destination, patch.content);
      git(['apply','--index','-'], destination, patch.content);
      const changed = git(['diff','--cached','--no-ext-diff','--no-renames','--name-only','-z'], destination).split('\0').filter(Boolean);
      if (changed.length !== patch.paths.length || changed.some(path => !patch.paths.includes(path))) throw new ConflictException('Staged paths do not match the approved patch.');
      git(['diff','--cached','--check'], destination);
      const diff = git(['diff','--cached','--no-ext-diff','--no-textconv','--no-renames'], destination);
      git(['commit','--no-gpg-sign','-m','Prepare approved local delivery candidate'], destination);
      const candidateCommit = git(['rev-parse','HEAD'], destination).trim();
      const value: Run = { ...run, status: 'candidate-ready', candidateCommit, branch, diff, approvedAt,
        verification: 'Git apply and whitespace checks passed. Repository tests not run. No remote publication performed.' };
      this.db.prepare('INSERT INTO delivery_candidates(run_id,checkout,candidate_commit) VALUES(?,?,?)').run(id,destination,candidateCommit);
      this.update(value);
      this.event(id, 'candidate.ready', { candidateCommit, branch });
      // Keep the isolated checkout for operator handoff; the source repository remains untouched.
      return value;
    } catch {
      rmSync(sandbox, { recursive: true, force: true });
      const value: Run = { ...run, status: 'failed', approvedAt, failure: 'Local patch could not be applied safely to the pinned base. Recreate the patch against the approved commit.' };
      this.update(value);
      this.event(id, 'build.failed', { reason: 'restricted local patch operation failed' });
      return value;
    }
  }
}
