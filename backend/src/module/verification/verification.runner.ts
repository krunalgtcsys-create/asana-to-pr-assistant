import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export type Profile = {id: string; checkout: string; executable: string; args: string[]; timeoutMs: number};
export type SandboxResult = {status: 'passed'|'failed'|'timed-out'|'blocked'; exitCode: number|null; output:string};
const systemRunners = new Set(['/usr/bin/node','/usr/bin/nodejs','/usr/bin/python3','/usr/bin/npm','/usr/bin/make','/usr/bin/pytest']);
const safeEnv = {PATH:'/usr/bin:/bin', LANG:'C.UTF-8', LC_ALL:'C.UTF-8',
  GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_SYSTEM:'/dev/null', GIT_CONFIG_NOSYSTEM:'1',
  GIT_CONFIG_COUNT:'0', GIT_TERMINAL_PROMPT:'0', GIT_NO_REPLACE_OBJECTS:'1', GIT_NO_LAZY_FETCH:'1'};
const maxSource = 16 * 1024 * 1024;
const maxOutput = 24 * 1024;
const safeHash = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
export const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;

export function readProfiles(path: string | undefined): Profile[] {
  if (!path) return [];
  if (!isAbsolute(path)) throw new ServiceUnavailableException('Verification configuration must use an absolute local path.');
  let config: unknown;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > 64000 || (st.mode & 0o077) !== 0 || (process.getuid && st.uid !== process.getuid())) throw new Error();
      const data = Buffer.alloc(64001);
      const size = readSync(fd,data,0,data.length,0);
      if (size > 64000) throw new Error();
      config = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(data.subarray(0,size)));
    } finally { closeSync(fd); }
  } catch {
    throw new ServiceUnavailableException('Verification profiles must be a valid private JSON file owned by this user (chmod 600).');
  }
  if (!Array.isArray(config) || config.length > 32) throw new ServiceUnavailableException('Configure at most 32 verification profiles.');
  const unique = new Set<string>();
  return config.map((row: unknown): Profile => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new ServiceUnavailableException('Invalid verification profile.');
    const v = row as Record<string, unknown>;
    if (typeof v.id !== 'string' || !safeId.test(v.id) || typeof v.checkout !== 'string' || !isAbsolute(v.checkout) ||
        typeof v.executable !== 'string' || !systemRunners.has(v.executable) || !Array.isArray(v.args) ||
        v.args.length > 24 || v.args.some(a => typeof a !== 'string' || a.length > 300 || /[\u0000-\u001f\u007f]/u.test(a)) ||
        !Number.isSafeInteger(v.timeoutMs) || Number(v.timeoutMs) < 250 || Number(v.timeoutMs) > 45000) {
      throw new ServiceUnavailableException('An invalid or unsupported command profile was configured.');
    }
    let checkout: string;
    try {
      checkout = realpathSync(v.checkout);
      if (!realpathSync(v.executable).startsWith('/usr/')) throw new Error();
    } catch { throw new ServiceUnavailableException('A configured repository or system runner is not available.'); }
    const tag = checkout + '\0' + v.id;
    if (unique.has(tag)) throw new ServiceUnavailableException('Verification profile IDs must be unique within each checkout.');
    unique.add(tag);
    return {id: v.id, checkout, executable: v.executable, args: [...v.args] as string[], timeoutMs: Number(v.timeoutMs)};
  });
}

function readGit(checkout: string, args: string[], maxBuffer: number, input?: Buffer) {
  try {
    return execFileSync('/usr/bin/git', ['-c','protocol.allow=never','-c','core.hooksPath=/dev/null',...args], {
      cwd: checkout, env: safeEnv, maxBuffer, input, timeout: 8000, stdio: ['pipe','pipe','pipe'],
    });
  } catch { throw new ConflictException('Could not read the exact candidate tree without running repository commands.'); }
}

function safeTreePath(name: string) {
  if (!name || name.length > 500 || /[\\\u0000-\u001f\u007f]/u.test(name)) return false;
  return name.split('/').every(p => {
    if (!p || p === '.' || p === '..') return false;
    // Do not stage common credentials, package caches or private work dirs.
    if (/^(?:\.git|\.ssh|\.aws|\.gnupg|\.npm|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.config|\.cache|\.data|node_modules|vendor|\.venv|venv|\.env(?:\.(?!example$|sample$).+)?)$/i.test(p)) return false;
    return !/(?:\.pem|\.key|\.p12|\.pfx|\.jks)$/i.test(p) && !/^id_(?:rsa|ed25519|ecdsa)$/i.test(p);
  });
}

export function snapshotCandidate(checkout: string, commit: string, destination: string) {
  if (!safeHash.test(commit)) throw new BadRequestException('Invalid candidate commit.');
  const z = readGit(checkout, ['ls-tree','-l','-r','-z',commit], 1_200_000);
  let listing: string;
  try { listing=new TextDecoder('utf-8', {fatal:true}).decode(z); }
  catch { throw new ConflictException('Candidate files have unsupported path encodings.'); }
  const records = listing.split('\0').filter(Boolean);
  if (records.length > 2048) throw new ConflictException('Candidate exceeds the local verification file limit.');
  let total = 0;
  const entries = records.map(line => {
    const m = /^(100644|100755) blob ([a-f0-9]{40,64}) +([0-9]+)\t([^\n]+)$/.exec(line);
    if (!m || !safeHash.test(m[2]) || !safeTreePath(m[4])) {
      throw new ConflictException('Candidate contains links, submodules, credential paths or filenames unsupported by isolation.');
    }
    const length = Number(m[3]);
    total += length;
    if (!Number.isSafeInteger(length) || length > maxSource || total > maxSource) {
      throw new ConflictException('Candidate source exceeds the 16 MB local verification limit.');
    }
    return {mode:m[1], object:m[2], length, file:m[4]};
  });
  const blobData = readGit(checkout, ['cat-file','--batch'], maxSource + 300000, Buffer.from(entries.map(e => e.object+'\n').join('')));
  let offset = 0;
  mkdirSync(destination, {mode:0o700});
  for (const entry of entries) {
    const end = blobData.indexOf(10,offset);
    if (end < offset || blobData.subarray(offset,end).toString('ascii') !== `${entry.object} blob ${entry.length}`) {
      throw new ConflictException('The candidate tree changed or could not be materialized exactly.');
    }
    offset=end+1;
    if (blobData[offset+entry.length] !== 10) throw new ConflictException('Incomplete candidate source.');
    const file = join(destination,entry.file);
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    writeFileSync(file,blobData.subarray(offset,offset+entry.length),{flag:'wx',mode:entry.mode==='100755'?0o700:0o600});
    offset+=entry.length+1;
  }
  if (offset !== blobData.length) throw new ConflictException('Unexpected candidate tree data.');
}

function sandboxArgs(dir: string) {
  return [
    '--die-with-parent','--new-session','--unshare-all','--cap-drop','ALL',
    '--ro-bind','/usr/bin','/usr/bin','--ro-bind','/usr/lib','/usr/lib',
    '--ro-bind-try','/usr/share/nodejs','/usr/share/nodejs',
    '--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64','--ro-bind-try','/bin','/bin',
    '--ro-bind-try','/etc/ld.so.cache','/etc/ld.so.cache',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/tmp/private-home',
    '--ro-bind',dir,'/work/source','--chdir','/work/source',
    '--clearenv','--setenv','PATH','/usr/bin:/bin','--setenv','LANG','C.UTF-8',
    '--setenv','HOME','/tmp/private-home','--setenv','TMPDIR','/tmp',
    '--setenv','PYTHONDONTWRITEBYTECODE','1','--setenv','CI','true',
  ];
}

function clean(text: Buffer) {
  return text.toString('utf8').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g,'')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'');
}
export async function runIsolated(profile: Profile, checkout: string, commit: string): Promise<SandboxResult> {
  const job = mkdtempSync(join(tmpdir(), 'scope-verify-'));
  const source = resolve(job,'source');
  try {
    snapshotCandidate(checkout,commit,source);
    const sandbox = sandboxArgs(source);
    // Linux counts threads for the real UID outside this PID namespace.
    // Put a bounded allowance above the current load, rather than blocking
    // users whose normal desktop already has more threads than a fixed cap.
    let processLimit: number;
    try {
      const uid = process.getuid?.();
      if (uid === undefined) throw new Error();
      const threads = execFileSync('/usr/bin/ps',['-u',String(uid),'-L','--no-headers','-o','lwp'],
        {env:safeEnv, timeout:1500, maxBuffer:200000}).toString().trim().split(/\s+/u).length;
      if (threads > 16000) throw new Error();
      processLimit = threads+64;
    } catch {
      return {status:'blocked',exitCode:null,output:'Could not set a bounded local process limit. No repository test command was started.'};
    }
    // Fail before the chosen command if namespace isolation is not available.
    try {
      execFileSync('/usr/bin/bwrap',[...sandbox,'--','/usr/bin/true'],{
        cwd:job, env:safeEnv, timeout:3500, maxBuffer:16000, stdio:['ignore','pipe','pipe'],
      });
    } catch {
      return {status:'blocked',exitCode:null,output:'Linux isolation is unavailable. No repository test command was started.'};
    }
    return await new Promise<SandboxResult>(done => {
      const chunks: Buffer[]=[];
      let size=0;
      let truncated=false;
      let timedOut=false;
      const ch=spawn('/usr/bin/prlimit',[
        '--as=1610612736','--cpu=25:30','--fsize=16777216','--nofile=128',`--nproc=${processLimit}`,'--',
        '/usr/bin/bwrap',...sandbox,'--',profile.executable,...profile.args,
      ],{cwd:job,env:safeEnv,stdio:['ignore','pipe','pipe']});
      const read=(buffer:Buffer) => {
        const rest=maxOutput-size;
        if(buffer.length>rest) truncated=true;
        if(rest>0) {
          const part=buffer.subarray(0,rest);
          chunks.push(part);size+=part.length;
        }
      };
      ch.stdout.on('data',read);
      ch.stderr.on('data',read);
      const timer=setTimeout(()=>{timedOut=true;ch.kill('SIGKILL');},profile.timeoutMs);
      ch.once('error',()=>{clearTimeout(timer);done({status:'blocked',exitCode:null,output:'The isolated system runner could not start.'});});
      ch.once('close',(exitCode)=>{
        clearTimeout(timer);
        const output = clean(Buffer.concat(chunks))+(truncated?'\n[Output truncated at 24 KiB]':'');
        const infrastructure=/^(?:bwrap:|prlimit:)/.test(output);
        done({status:timedOut?'timed-out':infrastructure?'blocked':exitCode===0?'passed':'failed',
          exitCode:timedOut||infrastructure?null:exitCode, output});
      });
    });
  } finally { rmSync(job,{recursive:true,force:true}); }
}
