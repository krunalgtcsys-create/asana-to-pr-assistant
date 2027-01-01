"use client";

import { useEffect, useState } from "react";
import { publicationApi, type DeliveryRun, type DeliveryState, type Mapping, type Publication } from "@/lib/connected-work";
import type { Ticket } from "@/types/ticket";
import { DeskDialog } from "./desk-dialog";

const statusLabel: Record<Publication["status"], string> = {
  "awaiting-publication-approval": "Awaiting separate approval",
  blocked: "Blocked",
  uncertain: "Remote result not verified",
  published: "Draft pull request verified",
};
function pullRequestLink(entry: Publication) {
  if (!entry.pullUrl) return null;
  try {
    const url = new URL(entry.pullUrl);
    const match = /^\/([A-Za-z0-9.-]+\/[A-Za-z0-9._-]+)\/pull\/[1-9]\d*$/.exec(url.pathname);
    return url.origin === "https://github.com" && match?.[1].toLowerCase() === entry.repository.toLowerCase() ? url.href : null;
  } catch { return null; }
}
function repositoryName(mapping?: Mapping) {
  const prefix = "https://github.com/";
  return mapping?.kind === "github" && mapping.location.startsWith(prefix)
    ? mapping.location.slice(prefix.length).replace(/\.git$|\/$/g, "") : null;
}

export function DraftPublication({ ticket, candidate, mapping, publishing, canLeave }: {
  ticket: Ticket; candidate: DeliveryRun; mapping?: Mapping; publishing: DeliveryState["publishing"]; canLeave: () => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<Publication[] | null>(null);
  const [review, setReview] = useState<Publication | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const repo = repositoryName(mapping);
  const allowed = !!repo && !!publishing.allowedRepositories?.some((entry) => entry.toLowerCase() === repo.toLowerCase());
  const current = ticket.revision === candidate.revision && ticket.approvedRevision === ticket.revision;
  const gate = publishing.available && allowed && current && !!candidate.candidateCommit && !!mapping;
  const remoteUncertain = records?.some((record) => record.status === "uncertain") ?? false;

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError("");
    void publicationApi.list(candidate.id).then((entries) => { if (active) setRecords(entries); }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Couldn’t load publication history.");
    });
    return () => { active = false; };
  }, [open, candidate.id]);

  const task = async (work: () => Promise<void>) => {
    setBusy(true); setNotice(""); setError("");
    try { await work(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The publication request failed."); }
    finally { setBusy(false); }
  };
  const store = (entry: Publication) => setRecords((previous) => [entry, ...(previous ?? []).filter((item) => item.id !== entry.id)]);

  return <details className="snapshot publication-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Draft pull request review</summary>
    {!records && !error && <p role="status">Loading publication history…</p>}
    {error && !review && <p className="banner error" role="alert">{error}</p>}
    {notice && <p className="banner success" role="status">{notice}</p>}
    {!current && <p className="tip">This candidate is not based on the current approved revision.</p>}
    {!publishing.available && <p className="tip">{publishing.reason ?? "Remote publication is not configured."}</p>}
    {publishing.available && (!repo || !allowed) && <p className="tip">Publication requires an explicitly permitted private GitHub mapping.</p>}
    {remoteUncertain && <p className="banner warning">An earlier remote attempt needs manual verification. Check its branch and pull request before trying again.</p>}
    {gate && repo && records && !remoteUncertain && <div className="form-stack publication-form">
      <p className="tip">Repository <code>{repo}</code> · Base <code>{mapping.ref}</code>. The backend checks approved scope, candidate commit and required QA before publishing.</p>
      <form className="intake-form" onSubmit={(event) => {
        event.preventDefault();
        if (!canLeave()) return;
        const value = new FormData(event.currentTarget);
        const branch = String(value.get("featureBranch") ?? "").trim();
        const title = String(value.get("title") ?? "").trim();
        const body = String(value.get("body") ?? "").trim();
        if (!branch.startsWith("feature/")) { setError("Use a destination branch beginning with feature/."); return; }
        void task(async () => {
          const result = await publicationApi.preview(candidate.id, { revision: candidate.revision, candidateCommit: candidate.candidateCommit!, repository: repo,
            branch, baseBranch: mapping.ref, title, body });
          store(result);
          if (result.status === "awaiting-publication-approval") setReview(result);
        });
      }}>
        <label>Feature branch <input name="featureBranch" defaultValue={candidate.branch?.startsWith("feature/") ? candidate.branch : ""} placeholder="feature/short-ticket-description" maxLength={120} required /></label>
        <label>Draft PR title <input name="title" defaultValue={ticket.title} maxLength={180} required /></label>
        <label>Draft PR description <textarea name="body" rows={4} maxLength={12000} required /></label>
        <div className="actions"><button type="submit" className="button secondary" disabled={busy}>Preview draft PR</button></div>
      </form>
    </div>}
    {!!records?.length && <ul className="action-list">{records.map((record) => {
      const url = pullRequestLink(record);
      return <li key={record.id}>
        <strong>{statusLabel[record.status]}</strong><p><code>{record.repository}</code> · <code>{record.branch}</code></p>
        {record.detail && <p>{record.detail}</p>}
        {record.branchSha && <p>Verified branch commit <code>{record.branchSha}</code></p>}
        {url && <a href={url} target="_blank" rel="noreferrer">Open draft PR{record.pullNumber ? ` #${record.pullNumber}` : ""} ↗</a>}
        {gate && !remoteUncertain && record.status === "awaiting-publication-approval" &&
          <button type="button" className="button secondary compact" disabled={busy} onClick={() => { setError(""); setReview(record); }}>Review publication approval</button>}
      </li>;
    })}</ul>}
    {review && <DeskDialog title="Push this feature branch and open a draft PR?" busy={busy} onDismiss={() => setReview(null)}>
      <p>Repository <code>{review.repository}</code></p>
      <p>Branch <code>{review.branch}</code> → base <code>{review.baseBranch}</code></p>
      <p>Candidate <code>{review.candidateCommit}</code><br/>Pinned base <code>{review.baseCommit}</code><br/>Scope revision {review.revision}</p>
      <p><strong>{review.title}</strong></p>
      <blockquote className="snapshot">{review.body}</blockquote>
      <p className="tip">This may write to GitHub. It will not merge, deploy, or update Asana.</p>
      {error && <p role="alert" className="banner error">{error}</p>}
      <div className="actions"><button type="button" className="button secondary" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
        <button type="button" className="button primary" disabled={busy || !gate || remoteUncertain} onClick={() => {
          if (!canLeave()) return;
          void task(async () => {
            try {
              const result = await publicationApi.publish(review);
              store(result); setReview(null);
              if (result.status === "published") setNotice("GitHub returned a verified draft pull request.");
            } catch (cause) {
              setReview(null);
              const updated = await publicationApi.list(candidate.id).catch(() => null);
              if (updated) setRecords(updated);
              else setRecords(null);
              throw cause;
            }
          });
        }}>Approve push and draft PR</button></div>
    </DeskDialog>}
  </details>;
}
