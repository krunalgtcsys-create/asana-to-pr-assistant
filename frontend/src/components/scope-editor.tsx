"use client";

import { useEffect, useState } from "react";
import { levels, type Level, type Scope, type Ticket } from "@/types/ticket";
import type { ExportFormat } from "@/lib/connected-work";
import { DeskDialog } from "./desk-dialog";

type Props = {
  ticket: Ticket;
  busy: boolean;
  onSave: (scope: Scope) => Promise<boolean>;
  onApprove: () => Promise<boolean>;
  onDownload: (format: "md" | ExportFormat) => Promise<boolean>;
  onDirtyChange: (dirty: boolean) => void;
};
const lists = [
  { key: "requirements", label: "Requirements" },
  { key: "questions", label: "Open questions" },
  { key: "acceptanceCriteria", label: "Acceptance criteria" },
] as const;

export function ScopeEditor({ ticket, busy, onSave, onApprove, onDownload, onDirtyChange }: Props) {
  const initial = ticket.scope!;
  const [scope, setScope] = useState(initial);
  const [listInputs, setListInputs] = useState(() => ({
    requirements: initial.requirements.join("\n"), questions: initial.questions.join("\n"), acceptanceCriteria: initial.acceptanceCriteria.join("\n"),
  }));
  const nextScope = {
    ...scope,
    requirements: listInputs.requirements.split("\n").map((line) => line.trim()).filter(Boolean),
    questions: listInputs.questions.split("\n").map((line) => line.trim()).filter(Boolean),
    acceptanceCriteria: listInputs.acceptanceCriteria.split("\n").map((line) => line.trim()).filter(Boolean),
  };
  const [confirming, setConfirming] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [replyReplacement, setReplyReplacement] = useState<string | null>(null);
  const dirty = JSON.stringify(nextScope) !== JSON.stringify(initial);
  const approved = ticket.approvedRevision === ticket.revision;
  const stale = ticket.approvedRevision !== null && !approved;
  const selected = nextScope.options.find((option) => option.level === nextScope.selected);
  const assisted = initial.provenance?.source === "ollama" && initial.options.some((option) =>
    option.level === "Low" && option.effort.trim() && option.effort !== "Not estimated"
  );
  const label = (level: Level) => level === "Low" ? (assisted ? "AI Estimate" : "Editable estimate") : level === "High" ? "Higher" : "Medium";
  const suggestReply = (value: string) => {
    if (scope.reply && scope.reply !== value) setReplyReplacement(value);
    else {
      setScope((previous) => ({ ...previous, reply: value }));
      setCopyStatus("Suggested reply inserted locally. Nothing was sent.");
    }
  };
  const missing = [
    !nextScope.requirements.length && "a requirement",
    !nextScope.acceptanceCriteria.length && "an acceptance criterion",
    !selected?.includes.trim() && "inclusions for the selected option",
    (!selected?.effort.trim() || selected.effort === "Not estimated") && "an effort estimate",
  ].filter(Boolean);
  useEffect(() => {
    onDirtyChange(dirty);
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      onDirtyChange(false);
    };
  }, [dirty, onDirtyChange]);


  return (
    <section className="panel draft" aria-labelledby="draft-title">
      <span className="eyebrow">02 / REVIEW · REVISION {ticket.revision}</span>
      <h2 id="draft-title">Scope draft</h2>
      <p className="muted">{initial.provenance?.source === "ollama" ? "Drafted with a local model. Check the source and verify every estimate."
        : initial.provenance?.source === "reviewer-edited" ? "Reviewer-edited. Check against the evidence before approval."
        : "Local template, not an AI estimate. Add and verify scope details before approval."} Use one line per list item.</p>
      {initial.provenance?.warning && <p className="banner warning" role="status">{initial.provenance.warning}</p>}
      <fieldset disabled={busy} className="draft-fields">
        {lists.map(({ key, label }) => <label key={key}>{label}
          <textarea value={listInputs[key]} rows={3} onChange={(event) => setListInputs((previous) => ({ ...previous, [key]: event.target.value }))} />
        </label>)}
        <fieldset className="option-fieldset"><legend>Choose an estimate option</legend>
          <p className="tip">Effort is an engineering range to review, not a quote or delivery commitment. The first option is not necessarily the lowest effort.</p>
          <div className="options">
            {levels.map((level) => {
              const option = scope.options.find((candidate) => candidate.level === level);
              if (!option) return null;
              const update = (key: "includes" | "excludes" | "effort", value: string) =>
                setScope((previous) => ({ ...previous, options: previous.options.map((item) => item.level === level ? { ...item, [key]: value } : item) }));
              return <div key={level} className={`option ${scope.selected === level ? "selected" : ""}`}>
                <label className="choose"><input type="radio" name="scope-option" value={level} checked={scope.selected === level} onChange={() => setScope({ ...scope, selected: level })}/>{label(level)}</label>
                {level === "Low" && <p className="tip">{assisted ? "Local model suggestion" : "AI estimate unavailable for this revision"}</p>}
                <label>Includes <textarea value={option.includes} maxLength={3000} rows={3} onChange={(event) => update("includes", event.target.value)}/></label>
                <label>Excludes <textarea value={option.excludes} maxLength={3000} rows={3} onChange={(event) => update("excludes", event.target.value)}/></label>
                <label>Effort range <input maxLength={700} value={option.effort} onChange={(event) => update("effort", event.target.value)}/></label>
                {option.rationale && <p className="estimate-rationale"><strong>Rationale</strong><br/>{option.rationale}</p>}
              </div>;
            })}
          </div>
        </fieldset>
        <section className="reply-guide" aria-labelledby="reply-guide-title">
          <h3 id="reply-guide-title">Reply for {label(scope.selected)}</h3>
          {selected?.replyDraft ? <>
            <details><summary>Preview the suggested reply</summary><blockquote className="snapshot">{selected.replyDraft}</blockquote></details>
            <button type="button" className="button secondary compact"
              disabled={busy || scope.reply === selected.replyDraft} onClick={() => suggestReply(selected.replyDraft!)}>
              Use suggested reply for this option
            </button>
          </> : <p className="tip">No reply suggestion was generated for this option. You can write one below.</p>}
        </section>
        <label>Client reply <span className="optional">Draft only</span>
          <textarea value={scope.reply} rows={4} maxLength={12000} onChange={(event) => { setScope({ ...scope, reply: event.target.value }); setCopyStatus(""); }} />
        </label>
        <div className="actions">
          <button type="button" className="button secondary compact" disabled={busy || !scope.reply.trim()} onClick={async () => {
            try { await navigator.clipboard.writeText(scope.reply.trim()); setCopyStatus("Draft copied. Nothing was sent."); }
            catch { setCopyStatus("Clipboard access is unavailable. Select the draft text and copy it manually."); }
          }}>Copy reply draft</button>
          {copyStatus && <span className="tip" role="status">{copyStatus}</span>}
        </div>
      </fieldset>
      {replyReplacement && <DeskDialog title="Replace the current reply draft?" onDismiss={() => setReplyReplacement(null)}>
        <p>The new suggestion replaces the text in the editor only. Nothing is sent.</p>
        <blockquote className="snapshot">{replyReplacement}</blockquote>
        <div className="actions">
          <button type="button" className="button secondary" onClick={() => setReplyReplacement(null)}>Keep current reply</button>
          <button type="button" className="button primary" onClick={() => {
            setScope((previous) => ({ ...previous, reply: replyReplacement }));
            setReplyReplacement(null);
            setCopyStatus("Suggested reply inserted locally. Nothing was sent.");
          }}>Replace draft</button>
        </div>
      </DeskDialog>}
      <div className="approval-area">
        {stale && <p className="banner warning" role="status">The previous approval is stale. Review and approve this revision.</p>}
        {dirty && <p className="tip" role="status">Unsaved changes. Save the new revision before approval or export.</p>}
        {!approved && missing.length > 0 && <p className="tip">Before approval, add {missing.join(", ")}.</p>}
        <div className="actions">
          <button type="button" className="button secondary" disabled={!dirty || busy} onClick={() => void onSave(nextScope)}>Save revision</button>
          {!approved && !confirming && <button type="button" className="button primary" disabled={dirty || busy || missing.length > 0} onClick={() => setConfirming(true)}>Review approval →</button>}
          <button type="button" className={`button ${approved ? "primary" : "secondary"}`} disabled={dirty || busy} onClick={() => void onDownload("md")}>{approved ? "Download Markdown ↓" : "Download draft ↓"}</button>
        </div>
        <div className="export-formats" aria-label={approved ? "Approved scope formats" : "Draft scope formats"}>
          <span>{approved ? "Approved" : "Draft"} formats:</span>
          <button type="button" className="button secondary compact" disabled={dirty || busy} onClick={() => void onDownload("docx")}>Download DOCX</button>
          <button type="button" className="button secondary compact" disabled={dirty || busy} onClick={() => void onDownload("pdf")}>Download PDF</button>
        </div>
        {confirming && !approved && <div className="confirm" aria-label="Confirm approval">
          <strong>Approve {label(scope.selected)} scope · revision {ticket.revision}?</strong>
          <p>This does not start a build or send anything.</p>
          <div className="actions">
            <button type="button" className="button primary" disabled={dirty || busy || missing.length > 0} onClick={async () => { if (await onApprove()) setConfirming(false); }}>Approve scope</button>
            <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>}
      </div>
    </section>
  );
}
