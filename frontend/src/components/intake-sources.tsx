"use client";

import { useEffect, useState } from "react";
import { asanaApi, type AsanaPreview, type AsanaStatus } from "@/lib/connected-work";
import type { Ticket } from "@/types/ticket";

export function PreviewSnapshot({ preview }: { preview: AsanaPreview }) {
  return <div className="snapshot">
    <span className="eyebrow">ASANA · {preview.project || "PROJECT NOT SPECIFIED"}</span>
    <h3>{preview.title}</h3>
    <strong>Description</strong><p>{preview.description || "No description."}</p>
    <strong>Comments</strong><p>{preview.comments || "No comments."}</p>
  </div>;
}

export function AsanaIntake({ onTicket }: { onTicket: (ticket: Ticket) => void }) {
  const [status, setStatus] = useState<AsanaStatus | null>(null);
  const [preview, setPreview] = useState<AsanaPreview | null>(null);
  const [taskId, setTaskId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const statusError = "Couldn’t read the local Asana connection.";
  useEffect(() => {
    let current = true;
    void asanaApi.status().then((value) => { if (current) setStatus(value); }).catch(() => { if (current) setError(statusError); });
    return () => { current = false; };
  }, []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Asana request failed."); }
    finally { setBusy(false); }
  };
  return <div className="source-action">
    <h2>Import from Asana</h2>
    {!status && !error && <p role="status">Checking the local connection…</p>}
    {error && <p className="banner error" role="alert">{error}</p>}
    {status && <div className="connection-labels">
      <span className="state">{status.readEnabled ? "Read enabled" : "Read not configured"}</span>
      <span className="state">{status.writeEnabled ? "Write enabled" : "Write not configured"}</span>
    </div>}
    {status?.readEnabled ? <>
      <form className="intake-form" onSubmit={(event) => { event.preventDefault(); setPreview(null); void run(async () => { setPreview(await asanaApi.preview(taskId.trim())); }); }}>
        <label>Asana task ID <input name="taskId" inputMode="numeric" value={taskId} required maxLength={48} onChange={(event) => { setTaskId(event.target.value); setPreview(null); }} /></label>
        <div className="actions"><button type="submit" className="button secondary" disabled={busy}>Preview task</button></div>
      </form>
      {preview && <><PreviewSnapshot preview={preview} /><div className="actions"><button type="button" className="button primary" disabled={busy} onClick={() => void run(async () => { onTicket(await asanaApi.import(preview)); })}>Import this snapshot →</button></div></>}
    </> : status && <p className="tip">Use Paste ticket meanwhile. Import requires an approved Asana connection and permitted project.</p>}
  </div>;
}
