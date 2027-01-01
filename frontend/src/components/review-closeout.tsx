"use client";

import { useEffect, useState } from "react";
import { reviewApi, type Closeout, type Feedback, type FeedbackKind } from "@/lib/connected-work";
import type { Ticket } from "@/types/ticket";

const labels: Record<FeedbackKind, string> = { bug: "Bug against scope", "new-scope": "New scope", clarify: "Needs clarification" };

export function ReviewCloseout({ ticket, canLeave }: { ticket: Ticket; canLeave: () => boolean }) {
  const [data, setData] = useState<{ feedback: Feedback[]; closeouts: Closeout[] } | null>(null);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const approved = ticket.revision === ticket.approvedRevision;
  useEffect(() => {
    if (!opened) return;
    let current = true;
    setError("");
    void reviewApi.list(ticket.id).then((value) => { if (current) setData(value); }).catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : "Couldn’t load the review log.");
    });
    return () => { current = false; };
  }, [opened, ticket.id]);
  const run = async (task: () => Promise<void>) => {
    setBusy(true); setError(""); setNotice("");
    try { await task(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t save the local review."); }
    finally { setBusy(false); }
  };

  return <details className="panel connected" onToggle={(event) => setOpened(event.currentTarget.open)}>
    <summary>Review feedback and closeout</summary>
    {error && <p className="banner error" role="alert">{error}</p>}
    {notice && <p className="banner success" role="status">{notice}</p>}
    {!data && !error && <p role="status">Loading the review log…</p>}
    {data && <div className="delivery-steps">
      <section className="source-action">
        <span className="eyebrow">REVIEW LOG · R{ticket.revision}</span><h2>Classify feedback</h2>
        <p className="tip">Use the approved scope as evidence. Classifying feedback records it locally; it does not change the client ticket or start a build.</p>
        <form className="intake-form" onSubmit={(event) => {
          event.preventDefault();
          if (!canLeave()) return;
          const form = event.currentTarget;
          const value = new FormData(form);
          const kind = String(value.get("kind")) as FeedbackKind;
          void run(async () => {
            const entry = await reviewApi.feedback(ticket.id, {
              revision: ticket.revision, kind, text: String(value.get("text") ?? "").trim(), evidence: String(value.get("evidence") ?? "").trim(),
            });
            setData({ ...data, feedback: [entry, ...data.feedback] });
            form.reset(); setNotice("Feedback classified and saved locally.");
          });
        }}>
          <label>Classification <select name="kind" defaultValue="clarify">{Object.entries(labels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
          <label>Review feedback <textarea name="text" required rows={3} maxLength={3000} /></label>
          <label>Evidence <textarea name="evidence" required rows={2} maxLength={1500} /></label>
          <div className="actions"><button type="submit" className="button secondary" disabled={busy}>Record feedback</button></div>
        </form>
        {!!data.feedback.length && <ul className="action-list">{data.feedback.map((entry) => <li key={entry.id}>
          <strong>{labels[entry.kind]} · r{entry.revision}</strong><p>{entry.text}</p>{entry.evidence && <p className="tip">{entry.evidence}</p>}
        </li>)}</ul>}
      </section>
      <section className="source-action">
        <span className="eyebrow">CLOSEOUT</span><h2>Record actual effort and acceptance</h2>
        <p className="tip">This saves a local closeout. It doesn’t close the Asana task or post a message.</p>
        {!approved ? <p className="banner warning">Approve the current scope revision before recording a closeout.</p> :
          <form className="intake-form" onSubmit={(event) => {
            event.preventDefault();
            if (!canLeave()) return;
            const form = event.currentTarget;
            const value = new FormData(form);
            void run(async () => {
              const entry = await reviewApi.closeout(ticket.id, {
                revision: ticket.revision, actualMinutes: Number(value.get("actualMinutes")),
                acceptanceEvidence: String(value.get("acceptanceEvidence") ?? "").trim(), lessons: String(value.get("lessons") ?? "").trim(),
              });
              setData({ ...data, closeouts: [entry, ...data.closeouts] });
              form.reset(); setNotice("Closeout saved locally.");
            });
          }}>
            <label>Actual effort (minutes) <input name="actualMinutes" type="number" min={1} max={1000000} step={1} required /></label>
            <label>Acceptance evidence <textarea name="acceptanceEvidence" required rows={3} maxLength={3000} /></label>
            <label>Lessons for next time <textarea name="lessons" rows={2} maxLength={3000} /></label>
            <div className="actions"><button type="submit" className="button secondary" disabled={busy}>Record closeout</button></div>
          </form>}
        {!!data.closeouts.length && <ul className="action-list">{data.closeouts.map((entry) => <li key={entry.id}>
          <strong>r{entry.revision} · {entry.actualMinutes} minutes</strong><p>{entry.acceptanceEvidence}</p>{entry.lessons && <p className="tip">{entry.lessons}</p>}
        </li>)}</ul>}
      </section>
    </div>}
  </details>;
}
