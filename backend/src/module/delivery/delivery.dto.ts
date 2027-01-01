import { BadRequestException } from '@nestjs/common';

export function input(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Invalid request.');
  return body as Record<string, unknown>;
}
export function text(value: unknown, name: string, max = 250): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || !value.trim()) {
    throw new BadRequestException(`${name} is required or invalid.`);
  }
  return value.trim();
}
export function integer(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new BadRequestException(`Invalid ${name}.`);
  return value;
}
export function branchRef(v: unknown): string {
  const branch = text(v, 'branch');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || branch.includes('..') || branch.includes('//') ||
      branch.split('/').some(p => !p || p.startsWith('.') || p.endsWith('.') || p.endsWith('.lock'))) {
    throw new BadRequestException('Use a simple named branch such as main or release/v1.');
  }
  return branch;
}
export function githubUrl(v: unknown): string {
  const val = text(v, 'GitHub HTTPS repository URL', 400);
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)\/?$/.exec(val);
  if (!m || m[2] === '.' || m[2] === '..') throw new BadRequestException('Use a GitHub HTTPS repository URL without credentials or query parameters.');
  return ('https://github.com/' + m[1] + '/' + m[2].replace(/\.git$/i, '')).toLowerCase();
}
function pathOk(path: string): boolean {
  return path.length <= 240 && /^[A-Za-z0-9_@.-][A-Za-z0-9_@./-]*$/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..' && !part.startsWith('.git') &&
       !/^\.env(?:\.|$)/i.test(part) && !/^id_(rsa|ed25519)$/i.test(part) && !/\.(?:pem|p12|key)$/i.test(part));
}
export function reviewedPatch(v: unknown): { content: string; paths: string[] } {
  if (typeof v !== 'string' || Buffer.byteLength(v) > 60_000 || v.includes('\0')) {
    throw new BadRequestException('Provide a UTF-8 Git diff under 60 KB.');
  }
  const content = v.replace(/\r\n/g, '\n').trimStart().replace(/\n*$/, '\n');
  const lines = content.split('\n');
  if (!lines[0]?.startsWith('diff --git ') || !lines.some(s => s.startsWith('@@ '))) {
    throw new BadRequestException('Provide a reviewed unified Git patch.');
  }
  const paths: string[] = [];
  for (const line of lines) {
    if (/^(GIT binary patch|Binary files |rename from |rename to |copy from |copy to |old mode |new mode |Submodule )/.test(line) ||
        /^(new file mode|deleted file mode) (?!100644$)/.test(line)) {
      throw new BadRequestException('Binary patches, copies, renames, symlinks and executable mode changes are unsupported.');
    }
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
      if (!match || match[1] !== match[2] || !pathOk(match[1]) || paths.includes(match[1])) {
        throw new BadRequestException('Patch contains an unsafe, unsupported, or duplicate path.');
      }
      paths.push(match[1]);
    }
  }
  if (!paths.length || paths.length > 20) throw new BadRequestException('Patch must touch one to twenty files.');
  return { content, paths };
}
