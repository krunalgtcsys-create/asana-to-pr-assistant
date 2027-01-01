"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { documentApi, type Extraction } from "@/lib/connected-work";
import type { AttachmentNote } from "@/types/ticket";

export type IntakeAttachment = {
  id: string;
  file: File;
  note: string;
  reviewed: boolean;
  result?: Extraction;
  error?: string;
};

export function attachmentMetadata(rows: IntakeAttachment[]): AttachmentNote[] {
  return rows.map((row) => ({
    name: row.file.name.slice(0, 180),
    status: row.reviewed && row.note.trim() ? "reviewed" : "unread",
    note: row.note.trim(),
  }));
}

function LocalPreview({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  const image = /^image\/(?:png|jpe?g|webp|gif)$/.test(file.type);
  const audio = /^audio\/(?:mpeg|mp4|x-m4a|wav|x-wav|ogg|webm)$/.test(file.type);
  const video = /^video\/(?:mp4|webm|quicktime)$/.test(file.type);
  useEffect(() => {
    if (!image && !audio && !video) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file, image, audio, video]);
  if (!url) return null;
  if (image) {
    // The href is generated only from this user-selected local file.
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="evidence-media" src={url} alt={`Local preview of ${file.name}`} />;
  }
  if (audio) return <audio className="evidence-media" src={url} controls preload="metadata" aria-label={`Local audio preview: ${file.name}`} />;
  return <video className="evidence-media" src={url} controls preload="metadata" aria-label={`Local video preview: ${file.name}`} />;
}

export function AttachmentEvidence({ rows, setRows, onInsert, disabled }: {
  rows: IntakeAttachment[];
  setRows: Dispatch<SetStateAction<IntakeAttachment[]>>;
  onInsert: (value: string) => void;
  disabled: boolean;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectionNote, setSelectionNote] = useState("");
  const update = (id: string, changes: Partial<IntakeAttachment>) => setRows((items) =>
    items.map((row) => row.id === id ? { ...row, ...changes } : row)
  );
  const read = async (row: IntakeAttachment) => {
    setBusyId(row.id);
    update(row.id, { error: undefined });
    try {
      const result = await documentApi.extract(row.file);
      update(row.id, { result, reviewed: false });
    } catch (cause) {
      update(row.id, { error: cause instanceof Error ? cause.message : "Couldn’t read this attachment. Add a note or transcript instead." });
    } finally { setBusyId(null); }
  };

  return <section className="source-action attachment-evidence" aria-labelledby="attachment-heading">
    <h2 id="attachment-heading">Attachment evidence</h2>
    <p className="tip">Up to eight files. Review each separately. Only notes and any text you explicitly insert are saved with the ticket, not the original files. Unread files are not analyzed as evidence.</p>
    <label>Choose attachments <input type="file" multiple
      accept=".doc,.docx,.pdf,.txt,.md,.csv,.jpg,.jpeg,.png,.webp,.gif,.wav,.mp3,.m4a,.ogg,.mp4,.webm,.mov" disabled={disabled || rows.length >= 8}
      onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        const remaining = 8 - rows.length;
        const accepted = files.slice(0, remaining).map((file) => ({ id: crypto.randomUUID(), file, note: "", reviewed: false }));
        setRows((previous) => [...previous, ...accepted].slice(0, 8));
        setSelectionNote(files.length > remaining ? "Only the first eight attachments were kept." : "");
        event.target.value = "";
      }} /></label>
    {selectionNote && <p role="status" className="banner warning">{selectionNote}</p>}
    {!!rows.length && <ol className="action-list attachments-list">{rows.map((row, index) => {
      const tooLarge = row.file.size > 8 * 1024 * 1024;
      const warnings = row.result?.warnings ?? [];
      return <li key={row.id}>
        <div className="attachment-label"><strong>{index + 1}. {row.file.name}</strong><span className="state">{row.reviewed ? "Reviewed" : "Unread"}</span></div>
        <p className="tip">{Math.max(1, Math.round(row.file.size / 1024))} KB{row.result?.kind ? ` · ${row.result.kind}` : ""}{row.result?.durationSeconds ? ` · ${Math.round(row.result.durationSeconds)} seconds` : ""}</p>
        <LocalPreview file={row.file} />
        <div className="actions">
          <button type="button" className="button secondary compact" disabled={disabled || busyId !== null || tooLarge} onClick={() => void read(row)}>{busyId === row.id ? "Reading…" : row.result ? "Read again" : "Read attachment"}</button>
          <button type="button" className="button secondary compact" disabled={disabled || busyId === row.id} onClick={() => setRows((previous) => previous.filter((entry) => entry.id !== row.id))}>Remove attachment {index + 1}</button>
        </div>
        {tooLarge && <p className="banner warning">This is over the 8 MB extraction limit. Add evidence manually or leave it unread.</p>}
        {row.error && <p className="banner error" role="alert">{row.error}</p>}
        {warnings.length > 0 && <ul className="banner warning">{warnings.map((warning, number) => <li key={number}>{warning}</li>)}</ul>}
        {row.result?.text && <details>
          <summary>Review extracted text</summary>
          <pre className="extract-preview">{row.result.text}</pre>
          <button type="button" className="button secondary compact" disabled={disabled} onClick={() => onInsert(row.result!.text)}>Insert into request for editing</button>
        </details>}
        {!!row.result && !row.result.text && <p className="tip">No text was extracted. Add a manual description or transcript if this file matters.</p>}
        <label>Description, transcript excerpt or evidence note <span className="optional">Optional</span>
          <textarea value={row.note} rows={2} maxLength={1000} disabled={disabled} onChange={(event) => update(row.id, { note: event.target.value, reviewed: false })}/>
        </label>
        <label className="checkline"><input type="checkbox" checked={row.reviewed} disabled={disabled || !row.note.trim()} onChange={(event) => update(row.id, { reviewed: event.target.checked })}/> I reviewed this attachment and its note.</label>
      </li>;
    })}</ol>}
  </section>;
}
