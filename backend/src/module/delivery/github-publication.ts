import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { git } from './delivery.git';

export type PublicationPayload = {
  repository: string; branch: string; baseBranch: string; baseCommit: string; candidateCommit: string;
  title: string; body: string;
};
type Pull = { number?: number; state?: string; draft?: boolean; title?: string; body?: string|null;
  head?: { ref?: string; sha?: string; repo?: { full_name?: string } };
  base?: { ref?: string; repo?: { full_name?: string } } };
export type Remote = {
  repository(): Promise<{ full_name?: string; private?: boolean; archived?: boolean }>;
  ref(branch: string): Promise<string|null>;
  pulls(payload: PublicationPayload): Promise<Pull[]>;
  push(payload: PublicationPayload): void;
  create(payload: PublicationPayload): Promise<void>;
};
export type PublicationOutcome =
  | { status: 'published'; branchSha: string; pullNumber: number; pullUrl: string; detail: string }
  | { status: 'blocked'|'uncertain'; branchSha?: string; detail: string };

const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const repoName = /^[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}$/;
export function getWriteSettings() {
  const allowed = (process.env.ASANA_GITHUB_WRITE_REPOSITORIES ?? '').split(',')
    .map(s => s.trim().toLowerCase()).filter(s => repoName.test(s) && !s.endsWith('/.') && !s.endsWith('/..'));
  const token = process.env.ASANA_GITHUB_WRITE_TOKEN ?? '';
  const enabled = process.env.ASANA_GITHUB_ALLOW_WRITE === 'true' &&
     /^github_pat_[A-Za-z0-9_]{20,250}$/.test(token) && allowed.length > 0;
  return { enabled, allowed, token: enabled ? token : '' };
}
export function requireWriteRepo(repository: string) {
  const settings = getWriteSettings();
  if (!settings.enabled || !settings.allowed.includes(repository))
    throw new ServiceUnavailableException('Draft PR publication requires an explicitly enabled fine-grained token and exact repository allowlist.');
  return settings.token;
}
function exactlyMatches(pull: Pull, p: PublicationPayload) {
  return pull.state === 'open' && pull.draft === true && pull.title === p.title &&
    (pull.body ?? '') === p.body && pull.head?.sha === p.candidateCommit && pull.head.ref === p.branch &&
    pull.head.repo?.full_name?.toLowerCase() === p.repository && pull.base?.ref === p.baseBranch &&
    pull.base.repo?.full_name?.toLowerCase() === p.repository &&
    Number.isSafeInteger(pull.number) && Number(pull.number) > 0;
}
function verifiedPull(pulls: Pull[], p: PublicationPayload): PublicationOutcome | null {
  if (!pulls.length) return null;
  if (pulls.length !== 1 || !exactlyMatches(pulls[0], p)) return {
    status: 'blocked', branchSha: p.candidateCommit,
    detail: 'A pull request already exists for this head and base, but does not match the approved open draft. Nothing was changed.'
  };
  const pullNumber = pulls[0].number!;
  return { status: 'published', branchSha: p.candidateCommit, pullNumber,
    pullUrl: 'https://github.com/' + p.repository + '/pull/' + pullNumber,
    detail: 'Verified the exact remote feature-branch commit and matching open draft pull request.' };
}

export async function publishExact(remote: Remote, p: PublicationPayload, mayWrite: () => void): Promise<PublicationOutcome> {
  let branchSha: string|undefined;
  try {
    const repo = await remote.repository();
    if (repo.full_name?.toLowerCase() !== p.repository || repo.private !== true || repo.archived === true)
      return {status:'blocked',detail:'Destination must be the explicitly mapped active, private GitHub repository.'};
    const existingHead = await remote.ref(p.branch);
    if (existingHead && existingHead !== p.candidateCommit)
      return {status:'blocked',detail:'Feature branch already exists at another commit. It was not overwritten.'};
    if (existingHead) {
      branchSha = existingHead;
      const result = verifiedPull(await remote.pulls(p), p);
      if (result) return result;
    }
    if (await remote.ref(p.baseBranch) !== p.baseCommit)
      return {status:'blocked',branchSha,detail:'Remote base moved. Rebuild and review a fresh candidate before publishing.'};
    if (!existingHead) {
      mayWrite();
      try { remote.push(p); } catch { /* Reconcile even if Git timed out or reports rejection. */ }
      const readBack = await remote.ref(p.branch);
      if (readBack && readBack !== p.candidateCommit)
        return {status:'blocked',detail:'Feature branch was occupied by a different commit. It was not overwritten.'};
      if (readBack !== p.candidateCommit)
        return {status:'uncertain',detail:'The feature branch was not verified. Check GitHub or retry this exact approval to reconcile.'};
      branchSha = readBack;
    }
    const matchedBefore = verifiedPull(await remote.pulls(p), p);
    if (matchedBefore) return matchedBefore;
    if (await remote.ref(p.baseBranch) !== p.baseCommit || await remote.ref(p.branch) !== p.candidateCommit)
      return {status:'blocked',branchSha,detail:'Remote branch state changed after push. Draft pull request was not created.'};
    mayWrite();
    try { await remote.create(p); } catch { /* GitHub confirms duplicates/validation by lookup; never resend blindly. */ }
    if (await remote.ref(p.branch) !== p.candidateCommit)
      return {status:'uncertain',branchSha,detail:'The remote feature branch changed before final verification. Inspect GitHub before continuing.'};
    const final = verifiedPull(await remote.pulls(p), p);
    return final ?? {status:'uncertain',branchSha,detail:'Exact feature branch verified, but draft pull request was not verified. Retry this approval to reconcile.'};
  } catch (err) {
    if (err instanceof ConflictException || err instanceof ServiceUnavailableException)
      return {status:'blocked',branchSha,detail:'The approval or QA evidence changed before another write could proceed. Review again.'};
    return {status:'uncertain',branchSha,detail:'GitHub verification was unavailable. Retry this exact approval to reconcile before any new write.'};
  }
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('Missing GitHub response.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.byteLength;
    if (size > 1_000_000) { await reader.cancel(); throw new Error('GitHub response exceeded size limit.'); }
    chunks.push(item.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
const refPath = (branch: string) => branch.split('/').map(encodeURIComponent).join('/');
export function createOnlyPushArgs(url: string, candidateCommit: string, branch: string) {
  const ref = 'refs/heads/' + branch;
  return ['push','--no-verify','--porcelain','--force-with-lease=' + ref + ':','--',url,candidateCommit + ':' + ref];
}
export function createGithubRemote(repository: string, token: string, checkout: string, scratch: string): Remote {
  if (!repoName.test(repository)) throw new ConflictException('Invalid publication repository.');
  const baseUrl = 'https://api.github.com/repos/' + repository;
  async function api<T>(path: string, body?: object, allowMissing = false): Promise<T|null> {
    const response = await fetch(baseUrl + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(9000),
      headers: {Authorization:'Bearer ' + token, Accept:'application/vnd.github+json',
        'X-GitHub-Api-Version':'2022-11-28', ...(body ? {'Content-Type':'application/json'} : {})},
      ...(body ? {body:JSON.stringify(body)} : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (allowMissing && response.status === 404) return null;
      throw new Error('GitHub request was unsuccessful.');
    }
    return await boundedJson(response) as T;
  }
  return {
    async repository() {
      return (await api<{full_name?:string;private?:boolean;archived?:boolean}>(''))!;
    },
    async ref(branch) {
      const result = await api<{ref?:string;object?:{sha?:string}}>('/git/ref/heads/' + refPath(branch),undefined,true);
      if (!result) return null;
      const commit = result.object?.sha;
      if (result.ref !== 'refs/heads/' + branch || !commit || !sha.test(commit)) throw new Error('Invalid GitHub reference.');
      return commit;
    },
    async pulls(p) {
      const q = new URLSearchParams({state:'all',head:repository.split('/')[0] + ':' + p.branch,base:p.baseBranch,per_page:'100'});
      const rows = await api<Pull[]>('/pulls?' + q.toString());
      if (!Array.isArray(rows)) throw new Error('Invalid GitHub list.');
      return rows;
    },
    push(p) {
      if (!sha.test(p.candidateCommit) || !p.branch.startsWith('feature/')) throw new ConflictException('Invalid approved ref.');
      const tmp = mkdtempSync(resolve(scratch,'publish-transport-'));
      try {
        // The dedicated token only enters a clean disposable bare repo's Git child.
        git(['init','--bare','--template=','--initial-branch=transport'],tmp);
        git(['fetch','--no-tags','--no-recurse-submodules','--',checkout,p.candidateCommit],tmp);
        if (git(['rev-parse','FETCH_HEAD'],tmp).trim() !== p.candidateCommit)
          throw new ConflictException('Private transport did not receive the exact reviewed candidate.');
        const url = 'https://github.com/' + repository + '.git';
        const auth = Buffer.from('x-access-token:' + token).toString('base64');
        const r = spawnSync('/usr/bin/git',createOnlyPushArgs(url,p.candidateCommit,p.branch),{cwd:tmp,encoding:'utf8',timeout:25000,maxBuffer:200000,env:{
          PATH:'/usr/bin:/bin', LANG:'C', LC_ALL:'C', GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_SYSTEM:'/dev/null',
          GIT_CONFIG_GLOBAL:'/dev/null', GIT_TERMINAL_PROMPT:'0', GIT_NO_REPLACE_OBJECTS:'1',
          GIT_OPTIONAL_LOCKS:'0', GIT_CONFIG_COUNT:'6',
          GIT_CONFIG_KEY_0:'http.https://github.com/.extraHeader', GIT_CONFIG_VALUE_0:'Authorization: Basic ' + auth,
          GIT_CONFIG_KEY_1:'http.followRedirects', GIT_CONFIG_VALUE_1:'false',
          GIT_CONFIG_KEY_2:'credential.helper', GIT_CONFIG_VALUE_2:'',
          GIT_CONFIG_KEY_3:'protocol.allow', GIT_CONFIG_VALUE_3:'never',
          GIT_CONFIG_KEY_4:'protocol.https.allow', GIT_CONFIG_VALUE_4:'always',
          GIT_CONFIG_KEY_5:'core.hooksPath', GIT_CONFIG_VALUE_5:'/dev/null',
        }});
        // Never persist Git stderr; failed transports can include secret-bearing diagnostics.
        if (r.status !== 0) throw new Error('Create-only push failed or was not confirmed.');
      } finally { rmSync(tmp,{recursive:true,force:true}); }
    },
    async create(p) {
      await api('/pulls',{ title:p.title, body:p.body, head:p.branch, base:p.baseBranch,
        draft:true, maintainer_can_modify:false });
    },
  };
}
