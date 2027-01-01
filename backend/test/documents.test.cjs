const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { DocumentsService } = require('../dist/module/documents/documents.service.js');

const safeScope = '# Example scope éclair\n\n**Status:** Approved | **Revision:** 4\n\n## Requirements\n- Optional Skip button.\n';
const service = () => new DocumentsService({ export: id => {
  assert.equal(id, 'synthetic');
  return safeScope;
}});
const tempfile = () => mkdtempSync(join(tmpdir(), 'doc-test-'));

test('DOCX export and re-import preserve reviewed scope and Unicode, without exposing draft or raw notes', async () => {
  const docs = service();
  const artifact = await docs.export('synthetic','docx');
  assert.equal(artifact.extension,'docx');
  assert.match(artifact.contentType,/wordprocessingml/);
  const imported = await docs.extract({originalname:'scope.docx', buffer:artifact.content});
  assert.match(imported.text,/Example scope éclair/);
  assert.match(imported.text,/Approved \| Revision: 4/);
  assert.match(imported.text,/Optional Skip button/);
  assert.equal(imported.warnings.length, 0);
});

test('PDF export is readable on import and includes a source page marker', async () => {
  const docs = service();
  const artifact = await docs.export('synthetic','pdf');
  assert.equal(artifact.contentType,'application/pdf');
  assert.equal(artifact.content.subarray(0,5).toString(),'%PDF-');
  const imported = await docs.extract({originalname:'scope.pdf', buffer:artifact.content});
  assert.match(imported.text,/\[Page 1\]/);
  assert.match(imported.text,/Optional Skip button/);
  assert.equal(imported.pages[0].page,1);
  assert.match(imported.pages[0].text,/Approved \| Revision: 4/);
});

test('missing uploads, invalid formats, mismatched extensions and untrusted OOXML declarations are rejected', async () => {
  const docs = service();
  await assert.rejects(() => docs.extract(), err => err.getStatus() === 400);
  await assert.rejects(() => docs.export('synthetic','html'), err => err.getStatus() === 400);
  await assert.rejects(() => docs.extract({originalname:'scope.docx', buffer:Buffer.from('%PDF-')}), err => err.getStatus() === 415);
  const dir = tempfile();
  try {
    const path=join(dir,'synthetic.docx');
    execFileSync('/usr/bin/python3',['-c', [
      'import sys, zipfile',
      "with zipfile.ZipFile(sys.argv[1], 'w') as z:",
      " z.writestr('[Content_Types].xml','<Types/>')",
      " z.writestr('word/document.xml','<!DOCTYPE x [<!ENTITY sample \"test\">]><x>&sample;</x>')",
    ].join('\n'),path]);
    await assert.rejects(() => docs.extract({originalname:'unsafe.docx',buffer:readFileSync(path)}), err => err.getStatus() === 422);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('scanned or blank PDF pages surface a warning instead of invented source text', async () => {
  const dir = tempfile();
  try {
    const path=join(dir,'blank.pdf');
    execFileSync('/usr/bin/python3',['-c', 'from reportlab.pdfgen import canvas; import sys; c=canvas.Canvas(sys.argv[1]); c.showPage(); c.save()', path]);
    const parsed=await service().extract({originalname:'blank.pdf',buffer:readFileSync(path)});
    assert.equal(parsed.text,'');
    assert.match(parsed.warnings.join(' '),/no searchable text/);
    assert.deepEqual(parsed.pages,[{page:1, text:''}]);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('image attachments expose dimensions and a manual-review status when OCR is off', async () => {
  const dir = tempfile();
  const previous = process.env.ASANA_DOCUMENT_OCR;
  process.env.ASANA_DOCUMENT_OCR = 'false';
  try {
    const file = join(dir,'fixture.png');
    execFileSync('/usr/bin/python3',['-c','from PIL import Image; import sys; Image.new("RGB", (12, 8), "#30352f").save(sys.argv[1])',file]);
    const uploaded = await service().extract({originalname:'fixture.png',buffer:readFileSync(file)});
    assert.equal(uploaded.kind,'image');
    assert.equal(uploaded.imageWidth,12);
    assert.equal(uploaded.imageHeight,8);
    assert.equal(uploaded.text,'');
    assert.equal(uploaded.needsManualReview,true);
    assert.match(uploaded.warnings.join(' '),/local OCR is off or unavailable/);
  } finally {
    if (previous === undefined) delete process.env.ASANA_DOCUMENT_OCR; else process.env.ASANA_DOCUMENT_OCR = previous;
    rmSync(dir,{recursive:true,force:true});
  }
});

test('audio attachments expose actual WAV duration without fabricating a transcript', async () => {
  const dir = tempfile();
  const previous = process.env.ASANA_WHISPER_MODEL;
  delete process.env.ASANA_WHISPER_MODEL;
  try {
    const file = join(dir,'fixture.wav');
    execFileSync('/usr/bin/python3',['-c',[
      'import sys, wave',
      'with wave.open(sys.argv[1],"wb") as f:',
      ' f.setparams((1,2,16000,0,"NONE","not compressed"))',
      ' f.writeframes(bytes(16000))',
    ].join('\n'),file]);
    const uploaded=await service().extract({originalname:'fixture.wav',buffer:readFileSync(file)});
    assert.equal(uploaded.kind,'audio');
    assert.equal(uploaded.durationSeconds,.5);
    assert.equal(uploaded.text,'');
    assert.equal(uploaded.needsManualReview,true);
    assert.match(uploaded.warnings.join(' '),/Local transcription is not configured/);
  } finally {
    if (previous !== undefined) process.env.ASANA_WHISPER_MODEL=previous;
    rmSync(dir,{recursive:true,force:true});
  }
});

test('bounded UTF-8 attachment preserves transcript text and rejects binary and fake images', async () => {
  const docs=service();
  const uploaded=await docs.extract({originalname:'notes.md',buffer:Buffer.from('Reply still needs approval.\nKeep the original scope.')});
  assert.equal(uploaded.kind,'text');
  assert.equal(uploaded.needsManualReview,false);
  assert.match(uploaded.text,/Reply still needs approval/);
  await assert.rejects(() => docs.extract({originalname:'bad.txt',buffer:Buffer.from([0x00,0xff])}), e=>e.getStatus()===415);
  await assert.rejects(() => docs.extract({originalname:'bad.png',buffer:Buffer.from('%PDF-1.4')}), e=>e.getStatus()===415);
  await assert.rejects(() => docs.extract({originalname:'bad.wav',buffer:Buffer.from('RIFF1111WAVE')}), e=>e.getStatus()===422);
});
