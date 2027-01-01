import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { branchRef, githubUrl, input, integer, text } from './delivery.dto';
import { createGithubRemote, PublicationPayload, publishExact, requireWriteRepo, Remote } from './github-publication';

type Context = {
  checkout: string; revision: number; candidateCommit: string; baseCommit: string;
  repository: string; baseBranch: string; qaDigest: string;
};
export type Publication = PublicationPayload & {
  id: string; runId: string; revision: number; qaDigest: string; approvalDigest: string; createdAt: string;
  status: 'awaiting-publication-approval'|'blocked'|'uncertain'|'published';
  approvedAt?: string; detail?: string; branchSha?: string; pullNumber?: number; pullUrl?: string;
};
type Factory = (repository:string, token:string, checkout:string, scratch:string) => Remote;
const digest = (s: unknown) => createHash('sha256').update(JSON.stringify(s)).digest('hex');

export class PublicationLedger {
  constructor(private readonly db: DatabaseSync, private readonly scratch: string,
    private readonly context: (runId:string, candidateCommit:string) => Context,
    private readonly event: (id:string, name:string, payload:object) => void,
    private readonly remote: Factory = createGithubRemote) {
    this.db.exec(`CREATE TABLE IF NOT EXISTS delivery_publications (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, payload TEXT NOT NULL, busy_until INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS publication_run_idx ON delivery_publications(run_id);`);
  }
  list(runId: string): Publication[] {
    return this.db.prepare('SELECT payload FROM delivery_publications WHERE run_id=? ORDER BY rowid DESC LIMIT 100')
      .all(runId).map(row => JSON.parse(String(row.payload)) as Publication);
  }
  private get(runId: string, id: string): Publication {
    const row = this.db.prepare('SELECT payload FROM delivery_publications WHERE run_id=? AND id=?')
      .get(runId,id) as {payload:string}|undefined;
    if (!row) throw new NotFoundException('Publication proposal not found.');
    return JSON.parse(row.payload) as Publication;
  }
  preview(runId: string, body: unknown) {
    const data = input(body);
    const candidateCommit = text(data.candidateCommit,'candidate commit',64);
    const c = this.context(runId,candidateCommit);
    const revision = integer(data.revision,'revision');
    const repository = githubUrl('https://github.com/' + text(data.repository, 'GitHub owner/repository', 150))
      .slice('https://github.com/'.length);
    const branch = branchRef(data.branch), baseBranch = branchRef(data.baseBranch);
    if (!branch.startsWith('feature/') || branch === baseBranch)
      throw new BadRequestException('Choose a new feature/ branch different from the mapped base.');
    if (revision !== c.revision || repository !== c.repository || baseBranch !== c.baseBranch)
      throw new ConflictException('Publication must use the mapped GitHub repository, approved revision, and mapped base.');
    requireWriteRepo(repository);
    const title = text(data.title,'pull request title',220);
    if (/[\r\n]/.test(title)) throw new BadRequestException('The PR title must use one line.');
    const prBody = data.body === undefined || data.body === '' ? '' : text(data.body,'pull request body',12000);
    const payload = { runId,revision,repository,branch,baseBranch,title,body:prBody,
      candidateCommit,baseCommit:c.baseCommit,qaDigest:c.qaDigest,draft:true };
    const approvalDigest = digest(payload);
    const same = this.list(runId).find(v => v.approvalDigest === approvalDigest);
    if (same) return same;
    const value: Publication = { ...payload,id:randomUUID(),approvalDigest,
      status:'awaiting-publication-approval',createdAt:new Date().toISOString() };
    this.db.prepare('INSERT INTO delivery_publications(id,run_id,payload) VALUES(?,?,?)').run(value.id,runId,JSON.stringify(value));
    this.event(value.id,'publication.previewed',{runId,approvalDigest});
    return value;
  }
  async confirm(runId: string,id:string, body:unknown) {
    const proposed = this.get(runId,id);
    const data = input(body);
    if (data.approvalDigest !== proposed.approvalDigest)
      throw new ConflictException('Confirmation does not match this exact publication preview.');
    if (proposed.status === 'published') return proposed;
    const token = requireWriteRepo(proposed.repository);
    const contextualize = () => {
      const c = this.context(runId,proposed.candidateCommit);
      if (c.revision !== proposed.revision || c.baseCommit !== proposed.baseCommit ||
          c.repository !== proposed.repository || c.baseBranch !== proposed.baseBranch || c.qaDigest !== proposed.qaDigest ||
          requireWriteRepo(proposed.repository) !== token)
        throw new ConflictException('Publication inputs or QA changed. Review a new publication preview.');
      return c;
    };
    const c = contextualize();
    const now = Date.now();
    const lease = now + 180000;
    const reserved = this.db.prepare('UPDATE delivery_publications SET busy_until=? WHERE id=? AND busy_until<=?')
      .run(lease,id,now);
    if (Number(reserved.changes) !== 1) throw new ConflictException('This publication is already being verified. Refresh its history before retrying.');
    const approvedAt = proposed.approvedAt ?? new Date().toISOString();
    try {
      this.event(id,'publication.confirmed',{approvalDigest:proposed.approvalDigest,approvedAt});
      const result = await publishExact(this.remote(proposed.repository,token,c.checkout,this.scratch),proposed,() => { contextualize(); });
      const next: Publication = { ...proposed,...result,approvedAt };
      this.db.prepare('UPDATE delivery_publications SET payload=? WHERE id=? AND busy_until=?').run(JSON.stringify(next),id,lease);
      this.event(id,'publication.'+ result.status,{branchSha:result.branchSha,...(result.status==='published'?{pullNumber:result.pullNumber}:{})});
      return next;
    } finally {
      this.db.prepare('UPDATE delivery_publications SET busy_until=0 WHERE id=? AND busy_until=?').run(id,lease);
    }
  }
}
