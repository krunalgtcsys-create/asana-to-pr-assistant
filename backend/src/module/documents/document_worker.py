"""Local subprocess. Never executes content from a document."""
from collections.abc import Iterable
from html import unescape
from pathlib import Path
import json
import math
import os
import re
import resource
import shutil
import subprocess
import sys
import xml.etree.ElementTree as XML
import zipfile
import wave

MAX_TEXT = 30000
MAX_PAGES = 50
MAX_ENTRIES = 1600
MAX_XML_BYTES = 6 * 1024 * 1024
MAX_ZIP_BYTES = 24 * 1024 * 1024
W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
W = '{' + W_NS + '}'
BASE = Path(sys.argv[3])
class Invalid(Exception):
    pass
class Unavailable(Exception):
    pass

def command(binary, args, timeout=12, capture=True, check=True):
    installed = shutil.which(binary)
    if not installed:
        raise Unavailable(f'This feature needs the local {binary} command. No file was sent outside this machine.')
    if capture:
        # Spool command output to bounded regular files rather than an unbounded pipe.
        with open(BASE / 'stdout', 'wb+') as out, open(BASE / 'stderr', 'wb+') as err:
            result = subprocess.run([installed, *args], stdin=subprocess.DEVNULL, stdout=out,
                                    stderr=err, timeout=timeout, check=False)
            out.seek(0); err.seek(0)
            result.stdout = out.read(MAX_ZIP_BYTES)
            result.stderr = err.read(4096)
    else:
        result = subprocess.run([installed, *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=timeout, check=False)
    if check and result.returncode != 0:
        raise Invalid('The document could not be read. It may be corrupted, encrypted, or unsupported.')
    return result

def clean(text):
    return ''.join(ch for ch in text if ch in '\n\t' or ord(ch) >= 32 and ord(ch) not in (127, 0xfffe, 0xffff)).strip()

def bounded(text, warnings):
    text = clean(text)
    if len(text) > MAX_TEXT:
        warnings.append('The preview was cut at 30,000 characters. Split the source if omitted sections matter.')
    return text[:MAX_TEXT]

def docx(path, warnings):
    with zipfile.ZipFile(path) as package:
        entries = package.infolist()
        if len(entries) > MAX_ENTRIES or sum(entry.file_size for entry in entries) > MAX_ZIP_BYTES:
            raise Invalid('The Word package expands past the local processing limit.')
        names = set(e.filename for e in entries)
        if len(names) != len(entries):
            raise Invalid('The Word package contains conflicting duplicate entries.')
        if any(n.lower().endswith('vbaproject.bin') or n.lower().startswith('word/embeddings/') for n in names):
            warnings.append('Embedded objects or macros were not opened.')
        if 'word/document.xml' not in names or '[Content_Types].xml' not in names:
            raise Invalid('The archive is not a valid .docx document.')
        main = package.getinfo('word/document.xml')
        if main.file_size > MAX_XML_BYTES or main.flag_bits & 1:
            raise Invalid('The Word text is too large or encrypted.')
        with package.open(main) as stream:
            raw = stream.read(MAX_XML_BYTES + 1)
        if len(raw) > MAX_XML_BYTES:
            raise Invalid('The Word text exceeded its processing limit.')
        decoded = raw.decode('utf-8-sig', errors='strict')
        if re.search(r'<!\s*(DOCTYPE|ENTITY)', decoded, re.I):
            raise Invalid('External or declared XML entities are not accepted.')
        tree = XML.fromstring(decoded)
        if tree.tag != W + 'document':
            raise Invalid('The document layout is not supported.')
        body = tree.find(W + 'body')
        if body is None:
            raise Invalid('No document body was found.')
        if (any(name.startswith(('word/header','word/footer','word/comments')) for name in names) or
            any(tree.find('.//' + W + tag) is not None for tag in ('drawing', 'object', 'ins', 'del'))):
            warnings.append('Images, headers, footers, embedded objects, comments and tracked deletions are not copied; review the original.')
        rows = []
        for paragraph in body.iter(W + 'p'):
            parts = []
            for item in paragraph.iter():
                if item.tag == W + 't':
                    parts.append(item.text or '')
                elif item.tag == W + 'tab':
                    parts.append('\t')
                elif item.tag == W + 'br':
                    parts.append('\n')
            line = ''.join(parts).strip()
            if line:
                rows.append(line)
        text = bounded('\n'.join(rows), warnings)
        if not text:
            warnings.append('No searchable Word text was found. Copy the required text into the ticket manually.')
        return text

def sandboxed(binary, args, timeout=12, check=True, model=None):
    if not shutil.which(binary) or not shutil.which('bwrap'):
        raise Unavailable(f'Isolated processing requires the local {binary} and bubblewrap commands.')
    sandbox = ['--die-with-parent', '--new-session', '--unshare-all', '--ro-bind', '/usr', '/usr']
    for d in ['/lib', '/lib64', '/bin', '/etc/fonts', '/etc/ld.so.cache', '/etc/localtime']:
        sandbox += ['--ro-bind-try', d, d]
    if model is not None:
        sandbox += ['--ro-bind', str(model), '/model.bin']
    sandbox += ['--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--bind', str(BASE), '/work',
                '--chdir', '/work', '--clearenv', '--setenv', 'HOME', '/tmp', '--setenv', 'LANG', 'C.UTF-8',
                shutil.which(binary), *args]
    result = command('bwrap', sandbox, timeout=timeout, check=False)
    if result.returncode != 0:
        if result.stderr.startswith(b'bwrap:'):
            raise Unavailable('Linux could not create the isolated document sandbox. Try a DOCX version or paste the source manually.')
        if check:
            raise Invalid('The document could not be read. It may be corrupted, encrypted, or unsupported.')
    return result

def legacy_doc(warnings):
    # Never run a legacy converter outside the restricted filesystem and
    # network namespace. Plain-text antiword is preferred when installed.
    if shutil.which('antiword'):
        result = sandboxed('antiword', ['-m', 'UTF-8.txt', '/work/input.doc'], timeout=15)
        warnings.append('Legacy .doc was read as text. Compare the extracted text against the original.')
        return bounded(result.stdout.decode('utf-8', errors='replace'), warnings)
    if not shutil.which('libreoffice'):
        raise Unavailable('Legacy .doc needs isolated LibreOffice Writer or antiword. Save as .docx or PDF and try again.')
    profile = BASE / 'profile' / 'user'
    profile.mkdir(parents=True, mode=0o700)
    (profile / 'registrymodifications.xcu').write_text(
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
        '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
        '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>'
        '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>'
        '</item></oor:items>', encoding='utf8')
    result = sandboxed('libreoffice',
        ['-env:UserInstallation=file:///work/profile', '--headless', '--nologo', '--norestore',
         '--convert-to', 'docx:Office Open XML Text', '--outdir', '/work', '/work/input.doc'], timeout=22, check=False)
    converted = BASE / 'input.docx'
    if result.returncode != 0 or not converted.is_file():
        raise Unavailable('Isolated legacy conversion is unavailable. Install LibreOffice Writer or save a .docx or PDF copy.')
    warnings.append('Legacy .doc was converted offline. Compare the extracted text against the original.')
    return docx(converted, warnings)

def pdf(warnings):
    name = '/work/input.pdf'
    info = sandboxed('pdfinfo', [name]).stdout.decode(errors='replace')
    if re.search(r'^Encrypted:\s+yes', info, re.M):
        raise Invalid('Encrypted PDFs cannot be imported. Use an unlocked copy you are authorized to share.')
    match = re.search(r'^Pages:\s+(\d+)', info, re.M)
    if not match or not 1 <= int(match[1]) <= MAX_PAGES:
        raise Invalid('Use a searchable PDF of 1 to 50 pages.')
    count = int(match[1])
    raw = sandboxed('pdftotext', ['-f', '1', '-l', str(count), '-layout', '-enc', 'UTF-8', name, '-']).stdout
    raw_pages = raw.decode('utf-8', errors='replace').split('\f')[:count]
    raw_pages.extend([''] * (count - len(raw_pages)))
    missing = [i for i, text in enumerate(raw_pages) if not clean(text)]
    if missing and os.environ.get('ASANA_DOCUMENT_OCR') == 'true':
        if not shutil.which('pdftoppm') or not shutil.which('tesseract'):
            warnings.append('Local OCR was requested but pdftoppm or Tesseract is unavailable.')
        else:
            for i in missing[:2]:
                number = str(i + 1)
                try:
                    img = '/work/ocr'
                    sandboxed('pdftoppm', ['-f', number, '-l', number, '-r', '120', '-png', '-singlefile', name, img], timeout=4)
                    raw_pages[i] = sandboxed('tesseract', [img + '.png', 'stdout', '-l', 'eng'], timeout=5).stdout.decode(errors='replace')
                except (Invalid, subprocess.TimeoutExpired):
                    continue
            warnings.append('Local English OCR was attempted on up to two pages; treat this text as uncertain and verify it against the source.')
    if any(not clean(text) for text in raw_pages):
        warnings.append('Some pages had no searchable text. Check those pages manually or use a searchable copy.')
    remaining = MAX_TEXT
    pages = []
    preview = []
    truncated = False
    for index, text in enumerate(raw_pages, 1):
        source = clean(text)
        label = f'[Page {index}]\n'
        room = max(0, remaining - len(label) - 2)
        body = source[:room]
        if len(source) > room:
            truncated = True
        pages.append({'page': index, 'text': body})
        if body:
            preview.append(label + body)
            remaining -= len(body) + len(label) + 2
    if truncated:
        warnings.append('The preview was cut at 30,000 characters. Split the file if omitted sections matter.')
    return '\n\n'.join(preview), pages

def image(kind, warnings):
    filename = '/work/input.' + kind
    probe = """import sys, json
from PIL import Image
Image.MAX_IMAGE_PIXELS = 12000000
with Image.open(sys.argv[1]) as img:
    w, h = img.size
    if w < 1 or h < 1 or w*h > 12000000 or w > 10000 or h > 10000:
        sys.exit(3)
    img.verify()
    print(json.dumps([w,h]))
"""
    raw = sandboxed('python3', ['-I', '-c', probe, filename], timeout=5, check=False)
    if raw.returncode != 0:
        if b'No module named' in raw.stderr:
            warnings.append('The local image validator is unavailable. Add a written description.')
            return {'text':'','warnings':warnings,'needsManualReview':True}
        raise Invalid('The image is corrupt or larger than the supported 12 million pixels.')
    try:
        width, height = json.loads(raw.stdout)
    except (TypeError, ValueError):
        raise Invalid('The image dimensions could not be verified.')
    metadata = {'imageWidth':width, 'imageHeight':height}
    if os.environ.get('ASANA_DOCUMENT_OCR') != 'true' or not shutil.which('tesseract'):
        warnings.append('Image received, but local OCR is off or unavailable. Add a description or paste any relevant text.')
        return {'text':'', 'warnings':warnings, 'needsManualReview':True, **metadata}
    try:
        out = sandboxed('tesseract', [filename, 'stdout', '-l', 'eng'], timeout=9).stdout.decode(errors='replace')
    except (Invalid, Unavailable, subprocess.TimeoutExpired):
        warnings.append('Local image OCR did not finish. Add a description or paste the relevant text.')
        return {'text':'', 'warnings':warnings, 'needsManualReview':True, **metadata}
    if clean(out):
        warnings.append('Text came from local English OCR; check it against the image before using it.')
    else:
        warnings.append('No text was recognized. Add a description for this image.')
    return {'text':bounded(out,warnings), 'warnings':warnings, 'needsManualReview':True, **metadata}

def media(kind, warnings):
    filename = '/work/input.' + kind
    video = kind in ('mp4','mov','webm')
    duration = 0.0
    wav_ok = False
    has_audio = not video
    if kind == 'wav':
        try:
            with wave.open(str(BASE/'input.wav'), 'rb') as f:
                duration = f.getnframes() / f.getframerate()
                wav_ok = f.getframerate() == 16000 and f.getsampwidth() == 2 and f.getnchannels() == 1
        except (wave.Error, EOFError, ZeroDivisionError):
            raise Invalid('The WAV header is missing or corrupt.')
    elif shutil.which('ffprobe'):
        raw = sandboxed('ffprobe', ['-v','error','-protocol_whitelist','file,pipe',
            '-show_entries','format=duration:stream=codec_type','-of','json',filename], timeout=6).stdout
        try:
            info = json.loads(raw)
            streams = [x.get('codec_type') for x in info.get('streams', [])]
            if (video and 'video' not in streams) or (not video and 'audio' not in streams):
                raise Invalid('The file does not contain the expected media stream.')
            has_audio = 'audio' in streams
            duration = float(info.get('format', {}).get('duration') or 0)
        except (ValueError, TypeError, AttributeError):
            raise Invalid('Media metadata could not be read.')
    metadata = {'durationSeconds': round(duration, 2)} if math.isfinite(duration) and duration > 0 else {}
    def fallback(message):
        warnings.append(message)
        return {'text':'', 'warnings':warnings, 'needsManualReview':True, **metadata}
    if not has_audio and (kind == 'wav' or shutil.which('ffprobe')):
        return fallback('No audio stream was found. Add notes about the visible content manually.')
    configured = os.environ.get('ASANA_WHISPER_MODEL','')
    if not configured or not shutil.which('whisper-cli'):
        return fallback('Local transcription is not configured. Paste a transcript or a description; no attachment was sent outside this device.')
    if not math.isfinite(duration) or duration <= 0:
        return fallback('The media duration could not be verified. Supply a transcript or convert to a short WAV first.')
    if duration > 90:
        return fallback('Offline transcription handles clips up to 90 seconds. Split the clip or supply a transcript.')
    model = Path(configured)
    if not model.is_absolute() or not model.is_file() or model.suffix.lower() != '.bin':
        return fallback('The approved offline Whisper model file is unavailable. Supply a transcript.')
    model = model.resolve()
    if model.stat().st_size > 700*1024*1024:
        return fallback('The configured model exceeds the memory budget for local transcription. Supply a transcript.')
    if not wav_ok and not shutil.which('ffmpeg'):
        return fallback('Local FFmpeg is unavailable for converting this audio. Supply a transcript or a 16 kHz mono WAV.')
    try:
        if not wav_ok:
            sandboxed('ffmpeg',['-nostdin','-v','error','-protocol_whitelist','file,pipe',
                '-i',filename,'-map','0:a:0','-vn','-t','90','-ac','1','-ar','16000',
                '-c:a','pcm_s16le','-threads','2','/work/preview.wav'], timeout=8)
            filename = '/work/preview.wav'
        sandboxed('whisper-cli', ['-m','/model.bin','-f',filename,'-t','2','-l','auto',
            '-nt','-otxt','-of','/work/transcript'], timeout=22, model=model)
        transcript = (BASE/'transcript.txt').read_text(encoding='utf8',errors='replace')
    except (Invalid, Unavailable, OSError, subprocess.TimeoutExpired):
        return fallback('Local transcription did not finish. Paste your own transcript or description.')
    if not clean(transcript):
        return fallback('No speech was recognized. Add a transcript or describe the relevant content.')
    warnings.append('Draft transcript produced offline. Check spoken words before using it in scope.')
    if video:
        warnings.append('Only spoken audio was transcribed. Add any important visual actions yourself.')
    return {'text':bounded(transcript,warnings), 'warnings':warnings, 'needsManualReview':True, **metadata}

def export_rows(md: str) -> Iterable[tuple[str,str]]:
    for line in md.splitlines():
        line = clean(unescape(line))
        if not line:
            continue
        if line.startswith('# '):
            yield ('title', line[2:])
        elif line.startswith('## '):
            yield ('heading', line[3:])
        else:
            yield ('text', line.replace('**', ''))

def make_docx(rows):
    doc = XML.Element(W+'document')
    body = XML.SubElement(doc, W+'body')
    for category, line in rows:
        p = XML.SubElement(body, W+'p')
        if category != 'text':
            ppr = XML.SubElement(p, W+'pPr')
            XML.SubElement(ppr, W+'spacing', {W+'before':'240',W+'after':'100'})
        r = XML.SubElement(p, W+'r')
        if category != 'text':
            rpr = XML.SubElement(r, W+'rPr')
            XML.SubElement(rpr, W+'b')
            XML.SubElement(rpr, W+'sz',{W+'val':'44' if category=='title' else '30'})
        XML.SubElement(r, W+'t').text = line
    XML.SubElement(body, W+'sectPr')
    with zipfile.ZipFile(BASE/'output.docx', 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr('word/document.xml',XML.tostring(doc, encoding='UTF-8',xml_declaration=True))

def make_pdf(rows):
    try:
        from reportlab.lib import colors
        from reportlab.lib.styles import ParagraphStyle
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        from reportlab.platypus import SimpleDocTemplate, Paragraph
        from xml.sax.saxutils import escape
        font_path = Path('/usr/share/fonts/truetype/dejavu')
        pdfmetrics.registerFont(TTFont('ScopeText', str(font_path/'DejaVuSans.ttf')))
        pdfmetrics.registerFont(TTFont('ScopeBold', str(font_path/'DejaVuSans-Bold.ttf')))
    except (ImportError,OSError):
        raise Unavailable('PDF export needs local ReportLab and DejaVu fonts. Use DOCX or Markdown in the meantime.')
    styles = {
        'title': ParagraphStyle('ScopeTitle', fontName='ScopeBold', fontSize=23, leading=29, spaceAfter=14, textColor=colors.HexColor('#20251d')),
        'heading': ParagraphStyle('ScopeHeading', fontName='ScopeBold', fontSize=14, leading=18, spaceBefore=12, spaceAfter=5, keepWithNext=True),
        'text': ParagraphStyle('ScopeBody', fontName='ScopeText', fontSize=10, leading=15, spaceAfter=5, splitLongWords=True),
    }
    doc = SimpleDocTemplate(str(BASE/'output.pdf'), title='Scope Desk · Ticket scope', subject='Scope and estimate', leftMargin=52,rightMargin=52, topMargin=55,bottomMargin=55)
    def footer(canvas, document):
        canvas.setFont('ScopeText', 8)
        canvas.setFillColor(colors.HexColor('#5a6454'))
        canvas.drawString(52,28,'Scope Desk · Export')
        canvas.drawRightString(document.pagesize[0]-52,28,str(document.page))
    doc.build([Paragraph(escape(text), styles[category]) for category, text in rows], onFirstPage=footer, onLaterPages=footer)

def main():
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_ZIP_BYTES, MAX_ZIP_BYTES))
    resource.setrlimit(resource.RLIMIT_AS, (700*1024*1024, 700*1024*1024))
    resource.setrlimit(resource.RLIMIT_CPU, (25, 30))
    os.umask(0o077)
    mode, kind = sys.argv[1:3]
    if mode == 'extract':
        warnings = []
        if kind == 'pdf':
            text, pages = pdf(warnings)
            return {'text':text, 'warnings':warnings, 'pages':pages}
        if kind == 'docx':
            return {'text':docx(BASE/'input.docx', warnings), 'warnings':warnings}
        if kind == 'doc':
            return {'text':legacy_doc(warnings), 'warnings':warnings}
        if kind in ('txt','md','csv'):
            text = bounded((BASE/('input.'+kind)).read_text(encoding='utf-8-sig'), warnings)
            if not text:
                warnings.append('No non-empty text was found. Paste the relevant content manually.')
            return {'text':text,'warnings':warnings}
        if kind in ('png','jpg','jpeg','webp','gif'):
            return image(kind, warnings)
        if kind in ('wav','mp3','m4a','ogg','opus','mp4','webm','mov'):
            return media(kind, warnings)

    if mode == 'export':
        rows = list(export_rows((BASE/'export.txt').read_text(encoding='utf8')))
        if kind == 'docx':
            make_docx(rows)
            return {}
        if kind == 'pdf':
            make_pdf(rows)
            return {}
    raise Invalid('Unsupported document operation.')

try:
    print(json.dumps(main(), ensure_ascii=False))
except Unavailable as error:
    print(json.dumps({'error':str(error),'code':'unavailable'}))
except Invalid as error:
    print(json.dumps({'error':str(error),'code':'invalid'}))
except (UnicodeError, XML.ParseError, zipfile.BadZipFile, OverflowError, RuntimeError, OSError, subprocess.TimeoutExpired):
    print(json.dumps({'error':'This document could not be processed safely. Try an unlocked, smaller Word or PDF file.', 'code':'invalid'}))
