"use client";

import { useEffect, useState } from "react";
import { codingApi, type CodingProposal, type Mapping } from "@/lib/connected-work";
import type { Ticket } from "@/types/ticket";
import { DeskDialog } from "./desk-dialog";

export function CodingAssistant({ ticket, mapping, estimateId, disabled, onBusy, onPatch }: {
  ticket: Ticket;
  mapping: Mapping;
  estimateId: string;
  disabled: boolean;
  onBusy: (value: boolean) => void;
  onPatch: (patch: string) => boolean;
}) {
  const [opened, setOpened] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [paths, setPaths] = useState("");
  const [proposal, setProposal] = useState<CodingProposal | null>(null);
  const [generated, setGenerated] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!opened) return;
    let current = true;
    setLoaded(false);
    void codingApi.status().then((config) => {
      if (current) setModel(config.enabled && config.model ? config.model : null);
    }).catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : "Couldn’t check local AI availability.");
    }).finally(() => { if (current) setLoaded(true); });
    return () => { current = false; };
  }, [opened]);

  const task = async (work: () => Promise<void>) => {
    setBusy(true); onBusy(true); setError(""); setNotice("");
    try { await work(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Local patch drafting failed."); }
    finally { setBusy(false); onBusy(false); }
  };
  const pathList = Array.from(new Set(paths.split(/\r?\n/).map((path) => path.trim()).filter(Boolean)));
  function dismiss() { setProposal(null); setGenerated(""); setError(""); }

  return <details className="snapshot coding-assistant" onToggle={(event) => setOpened(event.currentTarget.open)}>
    <summary>Draft a patch with local AI</summary>
    {!loaded && <p role="status" className="tip">Checking local model availability…</p>}
    {error && !proposal && <p role="alert" className="banner error">{error}</p>}
    {notice && <p role="status" className="banner success">{notice}</p>}
    {loaded && !model && <p className="tip">No local coding model is configured. You can still paste a reviewed patch manually.</p>}
    {loaded && model && <>
      <p className="tip">Model <code>{model}</code>. Choose only the repository files needed for this patch. The approved scope and those file contents are made available to the local model only after you confirm.</p>
      <label>Exact repository-relative files <textarea rows={3} value={paths} maxLength={3000} disabled={disabled || busy} spellCheck={false} onChange={(event) => setPaths(event.target.value)} placeholder={"src/example.ts\nsrc/example.test.ts"} /></label>
      <div className="actions">
        <button type="button" className="button secondary compact" disabled={disabled || busy || !pathList.length}
          onClick={() => void task(async () => {
            setGenerated("");
            setProposal(await codingApi.propose({ ticketId: ticket.id, revision: ticket.revision, mappingId: mapping.id, estimateId, paths: pathList }));
          })}>Review AI patch request</button>
      </div>
    </>}
    {proposal && <DeskDialog title={generated ? "Review the suggested patch" : "Approve this local AI patch request?"} busy={busy} onDismiss={dismiss}>
      <p>Scope r{proposal.revision} · Repository <code>{mapping.location}</code></p>
      <p>Base <code>{proposal.baseCommit}</code> · Model <code>{proposal.model}</code></p>
      <p>Exact files:</p><ul className="coding-paths">{proposal.paths.map((path) => <li key={path}><code>{path}</code></li>)}</ul>
      {generated ? <><p className="tip">Review the contents; this generated patch has not been applied or tested.</p><pre className="patch-view">{generated}</pre></> : <p className="tip">Drafting does not edit files, run commands, or publish anything. The result is an editable patch for separate review.</p>}
      {error && <p role="alert" className="banner error">{error}</p>}
      <div className="actions">
        <button type="button" disabled={busy} className="button secondary" onClick={dismiss}>Cancel</button>
        {generated ? <button type="button" className="button primary" onClick={() => {
          if (onPatch(generated)) { dismiss(); setNotice("Suggested patch inserted. Review and edit it before preparing a build."); }
        }}>Use patch in editor</button> :
          <button type="button" className="button primary" disabled={busy || disabled || proposal.revision !== ticket.revision || proposal.baseCommit !== mapping.baseCommit}
            onClick={() => void task(async () => {
              const result = await codingApi.generate(proposal);
              if (!result.patch?.trim()) throw new Error(result.error ?? `No patch received. Drafting status: ${result.status}.`);
              setGenerated(result.patch);
            })}>{busy ? "Drafting locally…" : "Approve local generation"}</button>}
      </div>
    </DeskDialog>}
  </details>;
}
