"use client";

import { useEffect, useState } from "react";
import { asanaApi, asanaLink, type AsanaAction, type AsanaPreview, type AsanaSource, type AsanaStatus } from "@/lib/connected-work";
import type { Ticket } from "@/types/ticket";
import { DeskDialog } from "./desk-dialog";
import { PreviewSnapshot } from "./intake-sources";

export function AsanaTicket({ ticket, onTicket, canLeave }: { ticket: Ticket; onTicket: (ticket: Ticket) => void; canLeave: () => boolean }) {
  const [record, setRecord] = useState<AsanaSource | null>(null);
  const [status, setStatus] = useState<AsanaStatus | null>(null);
  const [opened, setOpened] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [text, setText] = useState(ticket.scope?.reply ?? "");
  const [preview, setPreview] = useState<AsanaPreview | null>(null);
  const [confirm, setConfirm] = useState<AsanaAction | null>(null);

  useEffect(() => {
    if (!opened) return;
    let current = true;
    setLoaded(false);
    void Promise.all([asanaApi.status(), asanaApi.source(ticket.id)]).then(([config, source]) => {
      if (current) { setRecord(source); setStatus(config); }
    }).catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : "Couldn’t load the Asana linkage.");
    }).finally(() => { if (current) setLoaded(true); });
    return () => { current = false; };
  }, [opened, ticket.id]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The Asana action failed."); }
    finally { setBusy(false); }
  };
  const update = (action: AsanaAction) => setRecord((previous) => previous ? { ...previous, actions: [action, ...previous.actions.filter((item) => item.id !== action.id)] } : previous);
  const target = record && asanaLink(record.sourceUrl);
  return <details className="panel connected" onToggle={(event) => setOpened(event.currentTarget.open)}>
    <summary>Asana source and comments</summary>
    {!loaded && <p role="status">Checking this ticket’s connection…</p>}
    {error && !confirm && <p className="banner error" role="alert">{error}</p>}
    {notice && <p className="banner success" role="status">{notice}</p>}
    {loaded && (record ? <>
      <p>Linked task: {target ? <a href={target} target="_blank" rel="noreferrer">{record.taskId} ↗</a> : <code>{record.taskId}</code>}</p>
      {status?.readEnabled ? <div className="actions"><button className="button secondary" disabled={busy} onClick={() => void run(async () => { setPreview(await asanaApi.preview(record.taskId)); })}>Preview latest source</button></div> : <p className="tip">Read is not configured. This snapshot is retained locally.</p>}
      {preview && <div className="source-action">
        <PreviewSnapshot preview={preview} />
        <p className="tip">Replacing the source creates a new revision and invalidates prior approval.</p>
        <button type="button" className="button secondary" disabled={busy} onClick={() => { if (canLeave()) void run(async () => {
          onTicket(await asanaApi.sync(ticket.id, ticket.revision, preview.previewId)); setPreview(null); setNotice("Local source snapshot updated.");
        }); }}>Apply this source revision</button>
      </div>}
      <form className="intake-form" onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        void run(async () => {
          update(await asanaApi.stage(ticket.id, ticket.revision, text.trim()));
          setNotice("Comment draft saved locally. Nothing was sent.");
        });
      }}>
        <label>Comment draft <textarea rows={4} value={text} maxLength={12000} required onChange={(event) => setText(event.target.value)} /></label>
        <div className="actions"><button className="button secondary" type="submit" disabled={busy || !text.trim()}>Save comment draft</button></div>
      </form>
      {!status?.writeEnabled && <p className="tip">Write is not configured. Comment drafts cannot be sent.</p>}
      {!!record.actions.length && <ul className="action-list">{record.actions.map((action) => <li key={action.id}>
        <strong>{action.status} · r{action.revision}</strong><p>{action.text}</p>
        {status?.writeEnabled && action.status.toLowerCase() === "draft" && action.revision === ticket.revision &&
          <button className="button secondary compact" disabled={busy} onClick={() => setConfirm(action)}>Review comment send</button>}
        {action.revision !== ticket.revision && action.status.toLowerCase() === "draft" && <span className="tip">Stale revision; create a new draft.</span>}
      </li>)}</ul>}
    </> : !error && <p className="tip">This ticket is local. Use Import from Asana when creating a linked ticket.</p>)}
    {confirm && <DeskDialog title="Send this exact Asana comment?" busy={busy} onDismiss={() => setConfirm(null)}>
      <p>Task <code>{record?.taskId}</code> · revision {confirm.revision}</p>
      <blockquote className="snapshot">{confirm.text}</blockquote>
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="actions"><button type="button" className="button secondary" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
        <button type="button" className="button primary" disabled={busy} onClick={() => void run(async () => {
          const result = await asanaApi.send(confirm.id, confirm.revision);
          update(result); setConfirm(null); setNotice(`Asana action status: ${result.status}.`);
        })}>Confirm send</button></div>
    </DeskDialog>}
  </details>;
}
