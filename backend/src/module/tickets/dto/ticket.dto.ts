import { BadRequestException } from '@nestjs/common';

export const levels = ['Low', 'Medium', 'High'] as const;
export type Level = typeof levels[number];
export type Scope = {
  requirements: string[];
  questions: string[];
  acceptanceCriteria: string[];
  reply: string;
  options: { level: Level; includes: string; excludes: string; effort: string; rationale?: string; replyDraft?: string }[];
  selected: Level;
  provenance?: { source: 'local-template' | 'ollama' | 'reviewer-edited'; warning?: string };
};
export type SourceType = 'manual' | 'document' | 'email' | 'whatsapp' | 'asana';
export type AttachmentNote = { name: string; status: 'reviewed' | 'unread'; note: string };
export type CreateTicket = { title: string; project: string; description: string; comments: string; sourceType?: SourceType; attachmentNotes?: AttachmentNote[] };
export type Ticket = CreateTicket & {
  id: string; revision: number; approvedRevision: number | null; scope: Scope | null;
  createdAt: string; updatedAt: string;
};

function fail(label: string): never { throw new BadRequestException(`Invalid ${label}.`); }
function record(v: unknown, label: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(label);
  return v as Record<string, unknown>;
}
function safeText(v: unknown, label: string, limit: number, required = false): string {
  if (typeof v !== 'string' || v.length > limit || v.includes('\0') || (required && !v.trim())) fail(label);
  return v.trim();
}
function list(v: unknown, label: string): string[] {
  if (!Array.isArray(v) || v.length > 50) fail(label);
  return v.map((row) => safeText(row, label, 4000, true));
}
function level(v: unknown): Level {
  if (v !== 'Low' && v !== 'Medium' && v !== 'High') fail('estimate level');
  return v;
}
export function createDto(body: unknown): CreateTicket {
  const v = record(body, 'ticket');
  const sourceType = v.sourceType ?? 'manual';
  if (sourceType !== 'manual' && sourceType !== 'document' && sourceType !== 'email' && sourceType !== 'whatsapp') fail('intake source');
  const notes = v.attachmentNotes ?? [];
  if (!Array.isArray(notes) || notes.length > 8) fail('attachment notes');
  const attachmentNotes: AttachmentNote[] = notes.map(value => {
    const row=record(value,'attachment note');
    if(row.status!=='reviewed' && row.status!=='unread')fail('attachment review status');
    return {name:safeText(row.name,'attachment name',180,true),status:row.status,note:safeText(row.note??'','attachment note',1000)};
  });
  return { sourceType, attachmentNotes, title: safeText(v.title, 'title', 180, true),
    project: safeText(v.project, 'project', 120, true),
    description: safeText(v.description, 'description', 30000, true),
    comments: safeText(v.comments ?? '', 'comments', 30000) };
}
export function revisionDto(body: unknown): number {
  const v = record(body, 'request').revision;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) fail('revision');
  return v;
}
export function scopeDto(body: unknown): Scope {
  const v = record(record(body, 'request').scope, 'scope');
  const raw = v.options;
  if (!Array.isArray(raw) || raw.length !== 3) fail('scope options');
  const options = raw.map((item) => {
    const option = record(item, 'scope option');
    return { level: level(option.level), includes: safeText(option.includes, 'inclusions', 3000),
      excludes: safeText(option.excludes, 'exclusions', 3000), effort: safeText(option.effort, 'effort', 700),
      ...(option.rationale === undefined ? {} : {rationale:safeText(option.rationale,'estimate rationale',1600)}),
      ...(option.replyDraft === undefined ? {} : {replyDraft:safeText(option.replyDraft,'option reply draft',3000)}) };
  });
  if (new Set(options.map((o) => o.level)).size !== 3) fail('duplicate scope levels');
  options.sort((a, b) => levels.indexOf(a.level) - levels.indexOf(b.level));
  return { requirements: list(v.requirements, 'requirements'), questions: list(v.questions, 'questions'),
    acceptanceCriteria: list(v.acceptanceCriteria, 'acceptance criteria'),
    reply: safeText(v.reply, 'reply', 12000), options, selected: level(v.selected) };
}

export function paginationDto(body: unknown) {
  const query = record(body, 'query');
  const number = (key: string, fallback: number, max: number) => {
    const raw = query[key];
    if (raw === undefined) return fallback;
    if (typeof raw !== 'string' || !/^[1-9][0-9]{0,5}$/.test(raw) || Number(raw) > max) fail(key);
    return Number(raw);
  };
  return { page: number('page', 1, 100000), pageSize: number('pageSize', 10, 50), q: safeText(query.q ?? '', 'search', 150) };
}
