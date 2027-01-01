import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, relative, resolve } from 'node:path';

const verifyHash = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const env: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '0',
  GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1',
  GIT_AUTHOR_NAME: 'Local Delivery Candidate', GIT_AUTHOR_EMAIL: 'candidate@example.invalid',
  GIT_COMMITTER_NAME: 'Local Delivery Candidate', GIT_COMMITTER_EMAIL: 'candidate@example.invalid',
};
export function allowedCheckout(raw: string) {
  if (!isAbsolute(raw)) throw new BadRequestException('Use a configured absolute checkout path.');
  const allowed = (process.env.ASANA_DELIVERY_CHECKOUTS ?? '').split(delimiter).filter(Boolean)
    .filter(isAbsolute).flatMap(path => { try { return [realpathSync(path)]; } catch { return []; } });
  if (!allowed.length) throw new ServiceUnavailableException('No delivery checkouts are configured. Add an exact local path to ASANA_DELIVERY_CHECKOUTS.');
  let path: string;
  try { path = realpathSync(raw); } catch { throw new BadRequestException('The configured checkout is unavailable.'); }
  if (!allowed.includes(path) || !statSync(path).isDirectory()) throw new BadRequestException('This checkout is not allowlisted.');
  try {
    const gitDir = lstatSync(resolve(path,'.git'));
    if (!gitDir.isDirectory() || gitDir.isSymbolicLink()) throw new Error();
  } catch { throw new BadRequestException('Delivery requires an ordinary local Git clone, not a worktree or linked Git directory.'); }
  return path;
}
export function git(args: string[], cwd: string, stdin?: string): string {
  const r = spawnSync('/usr/bin/git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'gc.auto=0',
    '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always',
    '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.required=false', ...args,
  ], { cwd, env, encoding: 'utf8', input: stdin, timeout: 10000, maxBuffer: 1_000_000 });
  if (r.status !== 0) throw new ConflictException('Git could not complete this restricted local operation. Verify the checkout, branch, or reviewed patch.');
  return r.stdout;
}
export function baseCommit(cwd: string, ref: string) {
  const value = git(['rev-parse', '--verify', `refs/heads/${ref}^{commit}`], cwd).trim();
  if (!verifyHash.test(value)) throw new ConflictException('Could not pin the expected base commit.');
  return value;
}
export function assertRegularPatchTargets(cwd: string, paths: string[]) {
  for (const path of paths) {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const p = resolve(cwd, parts.slice(0, i).join('/'));
      if (relative(cwd, p).startsWith('..')) throw new BadRequestException('Patch would leave the isolated checkout.');
      let st;
      try { st = lstatSync(p); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
        throw error;
      }
      if ((i === parts.length ? !st.isFile() : !st.isDirectory()) || st.isSymbolicLink())
        throw new BadRequestException('Patch target is not a regular file or follows a symlink.');
    }
  }
}
