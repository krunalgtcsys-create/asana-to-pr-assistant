import { BadRequestException, Inject, Injectable, ServiceUnavailableException, UnprocessableEntityException, UnsupportedMediaTypeException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { TicketsService } from '../tickets/tickets.service';

export const maxUploadBytes = 8 * 1024 * 1024;
const maxExportBytes = 5 * 1024 * 1024;
const maxWorkers = 2;
const workerPath = resolve(__dirname, '../../../src/module/documents/document_worker.py');
export type DocumentUpload = { originalname: string; buffer: Buffer };
export type AttachmentKind = 'document' | 'text' | 'image' | 'audio' | 'video';
export type ExtractedDocument = {
  name: string;
  kind: AttachmentKind;
  text: string;
  warnings: string[];
  needsManualReview: boolean;
  pages?: { page: number; text: string }[];
  durationSeconds?: number;
  imageWidth?: number;
  imageHeight?: number;
};
type WorkerStatus = { error?: string; code?: string };
type FileExtension =
  'doc' | 'docx' | 'pdf' | 'txt' | 'md' | 'csv'
  | 'png' | 'jpg' | 'jpeg' | 'webp' | 'gif'
  | 'wav' | 'mp3' | 'm4a' | 'ogg' | 'opus'
  | 'mp4' | 'webm' | 'mov';
const fileKinds: Record<FileExtension, AttachmentKind> = {
  doc: 'document', docx: 'document', pdf: 'document', txt: 'text', md: 'text', csv: 'text',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image',
  wav: 'audio', mp3: 'audio', m4a: 'audio', ogg: 'audio', opus: 'audio',
  mp4: 'video', webm: 'video', mov: 'video',
};
const prefix = (bytes: Buffer, sequence: string, offset = 0, encoding: BufferEncoding = 'ascii') => {
  const magic = Buffer.from(sequence, encoding);
  return bytes.subarray(offset, offset + magic.length).equals(magic);
};
function verifySignature(extension: FileExtension, bytes: Buffer): boolean {
  switch (extension) {
    case 'doc': return prefix(bytes, 'd0cf11e0a1b11ae1', 0, 'hex');
    case 'docx': return prefix(bytes, '504b0304', 0, 'hex');
    case 'pdf': return prefix(bytes, '%PDF-');
    case 'png': return prefix(bytes, '89504e470d0a1a0a', 0, 'hex');
    case 'jpg': case 'jpeg': return prefix(bytes, 'ffd8ff', 0, 'hex');
    case 'gif': return prefix(bytes, 'GIF87a') || prefix(bytes, 'GIF89a');
    case 'webp': return prefix(bytes, 'RIFF') && prefix(bytes, 'WEBP', 8);
    case 'wav': return prefix(bytes, 'RIFF') && prefix(bytes, 'WAVE', 8);
    case 'ogg': case 'opus': return prefix(bytes, 'OggS');
    case 'mp3': return prefix(bytes, 'ID3') || (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    case 'mp4': case 'm4a': case 'mov': return prefix(bytes, 'ftyp', 4);
    case 'webm': return prefix(bytes, '1a45dfa3', 0, 'hex');
    case 'txt': case 'md': case 'csv':
      try {
        const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value);
      } catch { return false; }
  }
}
function validateUpload(file: DocumentUpload | undefined): { name: string; kind: AttachmentKind; extension: FileExtension; buffer: Buffer } {
  if (!file || typeof file.originalname !== 'string' || !Buffer.isBuffer(file.buffer) || !file.buffer.length || file.buffer.length > maxUploadBytes) {
    throw new BadRequestException('Upload one non-empty attachment of up to 8 MB.');
  }
  const name = basename(file.originalname.replace(/\\/g, '/')).replace(/[\u0000-\u001F\u007F]/gu, '').slice(-180);
  const extension = extname(name).slice(1).toLowerCase() as FileExtension;
  if (!Object.hasOwn(fileKinds, extension)) {
    throw new UnsupportedMediaTypeException('Use Word, PDF, TXT/MD/CSV, PNG/JPG/WebP/GIF, WAV/MP3/M4A/OGG/OPUS or MP4/MOV/WebM.');
  }
  if (!verifySignature(extension, file.buffer)) {
    throw new UnsupportedMediaTypeException('The attachment contents do not match the extension. Re-export in a supported format and try again.');
  }
  return { name, kind: fileKinds[extension], extension, buffer: file.buffer };
}

@Injectable()
export class DocumentsService {
  private active = 0;
  constructor(@Inject(TicketsService) private readonly tickets: TicketsService) {}

  private async worker<T>(action: (dir: string) => Promise<T>): Promise<T> {
    if (this.active >= maxWorkers) throw new ServiceUnavailableException('Document processing is busy. Try again in a moment.');
    this.active++;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), 'scope-doc-'));
      return await action(dir);
    } finally {
      this.active--;
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  private invoke(mode: 'extract' | 'export', format: FileExtension, dir: string): Promise<WorkerStatus & Record<string, unknown>> {
    return new Promise((resolveResult, reject) => {
      try {
        execFile('/usr/bin/python3', ['-I', workerPath, mode, format, dir], {
          cwd: dir, maxBuffer: 300_000, timeout: 48_000,
          env: { PATH: '/usr/bin:/usr/local/bin:/bin', LANG: 'C.UTF-8', HOME: dir,
            ASANA_DOCUMENT_OCR: process.env.ASANA_DOCUMENT_OCR === 'true' ? 'true' : 'false',
            ASANA_WHISPER_MODEL: process.env.ASANA_WHISPER_MODEL ?? '' },
        }, (err, stdout) => {
          if (err) {
            if (err.code === 'ENOENT') return reject(new ServiceUnavailableException('The local Python document worker is not installed.'));
            if (err.killed) return reject(new UnprocessableEntityException('The document took too long to process. Try a smaller file.'));
            return reject(new UnprocessableEntityException('The document could not be processed safely. Try a simpler Word or PDF file.'));
          }
          try {
            const result = JSON.parse(stdout) as WorkerStatus & Record<string, unknown>;
            if (result.error) return reject(result.code === 'unavailable'
              ? new ServiceUnavailableException(result.error) : new UnprocessableEntityException(result.error));
            resolveResult(result);
          } catch {
            reject(new UnprocessableEntityException('The document worker did not return a valid result.'));
          }
        });
      } catch {
        reject(new UnprocessableEntityException('The local document worker could not start.'));
      }
    });
  }

  async extract(file?: DocumentUpload): Promise<ExtractedDocument> {
    const { name, kind, extension, buffer } = validateUpload(file);
    return this.worker(async dir => {
      await writeFile(join(dir, 'input.' + extension), buffer, { flag: 'wx', mode: 0o600 });
      const result = await this.invoke('extract', extension, dir);
      if (typeof result.text !== 'string' || !Array.isArray(result.warnings)) throw new UnprocessableEntityException('No document preview was returned.');
      const pages = Array.isArray(result.pages) ? { pages: result.pages as { page: number; text: string }[] } : {};
      const metadata: Partial<ExtractedDocument> = {};
      for (const k of ['durationSeconds', 'imageWidth', 'imageHeight'] as const) {
        const v = result[k];
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) metadata[k] = v;
      }
      return { name, kind, text: result.text, warnings: result.warnings as string[],
        needsManualReview: !result.text.trim() || result.needsManualReview === true, ...pages, ...metadata };
    });
  }

  async export(id: string, format: unknown) {
    if (format !== 'docx' && format !== 'pdf') throw new BadRequestException('Choose docx or pdf as an export format.');
    // The same export path guarantees the same revision and the same
    // client-safe content: no raw source, internal comments, reply draft or logs.
    const markdown = this.tickets.export(id);
    if (Buffer.byteLength(markdown) > 700_000) throw new UnprocessableEntityException('The scope is too large for a formatted export. Use Markdown or shorten the scope.');
    return this.worker(async dir => {
      await writeFile(join(dir, 'export.txt'), markdown, { flag: 'wx', mode: 0o600 });
      await this.invoke('export', format, dir);
      const content = await readFile(join(dir, 'output.' + format));
      if (!content.length || content.length > maxExportBytes) throw new UnprocessableEntityException('The formatted export exceeded its size limit.');
      return { content, extension: format, contentType: format === 'pdf' ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    });
  }
}
