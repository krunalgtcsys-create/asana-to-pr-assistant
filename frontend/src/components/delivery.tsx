"use client";

import { useEffect, useState } from "react";
import { deliveryApi, githubApi, type DeliveryRun, type DeliveryState, type GitHubPreview, type Mapping } from "@/lib/connected-work";
import type { Ticket } from "@/types/ticket";
import { DeskDialog } from "./desk-dialog";
import { QaEvidence } from "./qa-evidence";
import { CodingAssistant } from "./coding-assistant";
import { DraftPublication } from "./draft-publication";
import { CommandVerification } from "./command-verification";

export function Delivery({ ticket, canLeave }: { ticket: Ticket; canLeave: () => boolean }) {
  const [data, setData] = useState<DeliveryState | null>(null);
  const [kind, setKind] = useState<Mapping["kind"]>("local");
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reviewed, setReviewed] = useState<DeliveryRun | null>(null);
  const [githubEnabled, setGithubEnabled] = useState<boolean | null>(null);
  const [githubPreview, setGithubPreview] = useState<GitHubPreview | null>(null);
  const [codingBusy, setCodingBusy] = useState(false);
  const [patchDraft, setPatchDraft] = useState("");
  const [mappingChoice, setMappingChoice] = useState("");
  const [estimateChoice, setEstimateChoice] = useState("");


  const [localPatches, setLocalPatches] = useState<Record<string, string>>({});
  const approved = ticket.approvedRevision === ticket.revision;
  const validEstimates = data?.estimates.filter((entry) => entry.revision === ticket.revision) ?? [];
  const chosenMapping = data?.mappings.find((entry) => entry.id === mappingChoice) ?? data?.mappings[0];
  const chosenEstimate = validEstimates.find((entry) => entry.id === estimateChoice) ?? validEstimates[0];
  const run = async (task: () => Promise<void>) => {
    setBusy(true); setError(""); setNotice("");
    try { await task(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The delivery action failed."); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!opened) return;
    let current = true;
    setError("");
    void deliveryApi.list(ticket.id).then((value) => { if (current) setData(value); }).catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : "Couldn’t load delivery records.");
    });
    return () => { current = false; };
  }, [opened, ticket.id]);

  useEffect(() => {
    if (!opened || kind !== "github") return;
    let current = true;
    setGithubEnabled(null);
    void githubApi.status().then((status) => {
      if (current) setGithubEnabled(status.enabled);
    }).catch(() => { if (current) setGithubEnabled(false); });
    return () => { current = false; };
  }, [opened, kind]);
  const saveRun = (entry: DeliveryRun) =>
    setData((previous) => previous ? { ...previous, runs: [entry, ...previous.runs.filter((item) => item.id !== entry.id)] } : previous);

  return <details className="panel connected" onToggle={(event) => setOpened(event.currentTarget.open)}>
    <summary>Delivery workbench</summary>
    {error && !reviewed && <p role="alert" className="banner error">{error}</p>}
    {notice && <p role="status" className="banner success">{notice}</p>}
    {!data && !error && <p role="status">Loading delivery records…</p>}
    {data && <div className="delivery-steps">
      <section className="source-action">
        <span className="eyebrow">01 / REPOSITORY</span><h2>Pin a checked-out repository</h2>
        <p className="tip">Only explicitly permitted local paths are accepted. A GitHub mapping checks the local checkout’s origin without fetching or connecting.</p>
        <form className="intake-form" onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget);
          const location = String(value.get("repository") ?? "").trim();
          const checkout = kind === "github" ? String(value.get("checkout") ?? "").trim() : undefined;
          const ref = String(value.get("ref") ?? "main").trim();
          void run(async () => {
            const mapped = await deliveryApi.map({ ticketId: ticket.id, kind, location, ref, checkout });
            setData({ ...data, mappings: [mapped, ...data.mappings] });
            setNotice("Repository mapping pinned locally.");
          });
        }}>
          <div className="fields-two">
            <label>Repository type <select value={kind} onChange={(event) => { setKind(event.target.value === "github" ? "github" : "local"); setGithubPreview(null); }}><option value="local">Local checkout</option><option value="github">GitHub origin + local checkout</option></select></label>
            <label>Base branch <input name="ref" defaultValue="main" required maxLength={120} onChange={() => setGithubPreview(null)} /></label>
          </div>
          <label>{kind === "local" ? "Absolute checkout path" : "GitHub repository URL"} <input key={kind} name="repository" required maxLength={1000} onChange={() => setGithubPreview(null)} placeholder={kind === "local" ? "/path/to/repository" : "https://github.com/owner/repository"} /></label>
          {kind === "github" && <div className="snapshot">
            <p className="tip">{githubEnabled === null ? "Checking online verification availability…" : githubEnabled ? "Optional, read-only GitHub verification. A matching local checkout is still required." : "Online verification is not configured. You can still verify the checkout’s origin locally."}</p>
            {githubEnabled && <button type="button" className="button secondary compact" disabled={busy} onClick={(event) => {
              const form = event.currentTarget.form;
              if (!form) return;
              const fields = new FormData(form);
              const url = String(fields.get("repository") ?? "").trim();
              const branch = String(fields.get("ref") ?? "").trim();
              setGithubPreview(null);
              if (!url || !branch) { setError("Enter a GitHub URL and branch before verifying online."); return; }
              void run(async () => { setGithubPreview(await githubApi.preview(url, branch)); });
            }}>Verify online</button>}
            {githubPreview && <p role="status">Verified {githubPreview.private ? "private" : "public"} repository branch {githubPreview.branch}, commit <code>{githubPreview.baseCommit}</code>. No repository was cloned or changed.</p>}
          </div>}
          {kind === "github" && <label>Absolute checkout path <input name="checkout" required maxLength={1000} /></label>}
          <div className="actions"><button type="submit" className="button secondary" disabled={busy}>Verify and pin checkout</button></div>
        </form>
        {!!data.mappings.length && <ul className="action-list">{data.mappings.map((entry) => <li key={entry.id}>
          <strong>{entry.ref}</strong><p>{entry.location}</p><code>{entry.baseCommit.slice(0, 12)}</code>
        </li>)}</ul>}
      </section>
      <section className="source-action">
        <span className="eyebrow">02 / ACCEPTANCE</span><h2>Record client acceptance</h2>
        <p className="tip">Internal scope approval does not represent client acceptance. Record acceptance only after you receive it; the local app does not verify it with the client.</p>
        {!approved ? <p className="banner warning">Approve the current scope revision first.</p> : <form className="intake-form" onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const evidence = String(new FormData(form).get("evidence") ?? "").trim();
          if (!evidence || !canLeave()) return;
          void run(async () => {
            const accepted = await deliveryApi.accept({ ticketId: ticket.id, revision: ticket.revision, evidence });
            setData({ ...data, estimates: [accepted, ...data.estimates] });
            setNotice("Client acceptance recorded as operator-attested. Nothing was sent.");
            form.reset();
          });
        }}>
          <label>Evidence of acceptance <textarea name="evidence" required rows={3} maxLength={1500} placeholder="Reference the client’s approval and date without adding unnecessary private details." /></label>
          <div className="actions"><button type="submit" className="button secondary" disabled={busy}>Record acceptance for r{ticket.revision}</button></div>
        </form>}
        {!!data.estimates.length && <ul className="action-list">{data.estimates.map((entry) => <li key={entry.id}><strong>r{entry.revision} · Operator-attested{entry.revision !== ticket.revision ? " · Earlier revision" : ""}</strong><p>{entry.evidence}</p></li>)}</ul>}
      </section>
      <section className="source-action">
        <span className="eyebrow">03 / LOCAL CANDIDATE</span><h2>Prepare a reviewed patch</h2>
        <p className="tip">Paste a unified patch you have reviewed. Preparation does not apply it; the next step asks for separate approval of the exact base commit and patch. No repo scripts are executed.</p>
        {!approved || !data.mappings.length || !validEstimates.length ?
          <p className="tip">Requires current scope approval, recorded acceptance, and a pinned repository.</p> :
          <form className="intake-form" onSubmit={(event) => {
            event.preventDefault();
            const params = new FormData(event.currentTarget);
            const patch = patchDraft;
            const mappingId = String(params.get("mappingId") ?? "");
            const estimateId = String(params.get("estimateId") ?? "");
            if (codingBusy || !patch.trim() || !canLeave()) return;
            void run(async () => {
              const result = await deliveryApi.propose({ ticketId: ticket.id, revision: ticket.revision, mappingId, estimateId, patch });
              setLocalPatches((previous) => ({ ...previous, [result.id]: patch }));
              saveRun(result); setNotice("Patch prepared. No code was changed.");
            });
          }}>
            <div className="fields-two">
              <label>Repository mapping <select className="bounded-select" name="mappingId" value={chosenMapping?.id ?? ""} disabled={codingBusy || busy} onChange={(event) => setMappingChoice(event.target.value)} required>{data.mappings.map((entry) => <option key={entry.id} value={entry.id}>{entry.ref} · {entry.location}</option>)}</select></label>
              <label>Acceptance <select className="bounded-select" name="estimateId" value={chosenEstimate?.id ?? ""} disabled={codingBusy || busy} onChange={(event) => setEstimateChoice(event.target.value)} required>{validEstimates.map((entry) => <option key={entry.id} value={entry.id}>r{entry.revision} · {entry.evidence.slice(0, 45)}</option>)}</select></label>
            </div>
            {chosenMapping && chosenEstimate && <CodingAssistant
              key={`${ticket.id}:${ticket.revision}:${chosenMapping.id}:${chosenEstimate.id}`}
              ticket={ticket} mapping={chosenMapping} estimateId={chosenEstimate.id} disabled={busy}
              onBusy={setCodingBusy}
              onPatch={(patch) => {
                if (patchDraft.trim() && patchDraft !== patch && !window.confirm("Replace the existing patch editor text with this suggestion?")) return false;
                setPatchDraft(patch);
                return true;
              }}
            />}
            <label>Unified patch <textarea name="patch" className="patch-input" rows={7} maxLength={60000} required placeholder="diff --git a/example.ts b/example.ts" spellCheck={false}
              value={patchDraft} disabled={codingBusy || busy} onChange={(event) => setPatchDraft(event.target.value)} /></label>
            <div className="actions"><button className="button secondary" type="submit" disabled={busy || codingBusy}>Prepare patch for review</button></div>
          </form>}
        {!!data.runs.length && <ul className="action-list">{data.runs.map((entry) => <li key={entry.id}>
          <strong>{entry.status === "candidate-ready" ? "Candidate ready locally" : entry.status === "failed" ? "Candidate preparation failed" : "Awaiting build approval"}</strong><p>r{entry.revision} · base <code>{entry.baseCommit.slice(0, 12)}</code></p>
          {entry.candidateCommit && <p>Candidate <code>{entry.candidateCommit}</code></p>}
          {entry.branch && <p>Branch <code>{entry.branch}</code></p>}
          {entry.verification && <p>{entry.verification}</p>}
          {entry.failure && <p className="banner error">{entry.failure}</p>}
          {entry.diff && <details><summary>View candidate diff</summary><pre className="patch-view">{entry.diff}</pre></details>}
          {entry.status === "candidate-ready" && <QaEvidence candidate={entry} busy={busy}
            onSave={(checks) => void run(async () => { saveRun(await deliveryApi.qa(entry, checks)); setNotice("Operator-attested QA evidence saved locally."); })}
            onDownload={(type) => void run(async () => { await deliveryApi.artifact(entry, type); setNotice("Download started."); })}
          />}
          {entry.status === "candidate-ready" && <CommandVerification ticket={ticket} candidate={entry} canLeave={canLeave} />}
          {entry.status === "candidate-ready" && <DraftPublication
            ticket={ticket} candidate={entry}
            mapping={data.mappings.find((mapping) => mapping.id === entry.mappingId)}
            publishing={data.publishing} canLeave={canLeave}
          />}
          {entry.status === "awaiting-build-approval" && (approved && entry.revision === ticket.revision ?
            <button type="button" className="button secondary compact" disabled={busy} onClick={() => void run(async () => {
              const result = await deliveryApi.run(entry.id);
              const patch = result.patch ?? localPatches[result.id];
              if (!patch) throw new Error("The exact patch preview is unavailable. Prepare a reviewed patch again.");
              setReviewed({ ...result, patch });
            })}>Review local build approval</button> :
            <p className="tip">This proposal belongs to an unapproved or earlier revision.</p>)}
        </li>)}</ul>}
      </section>
      <section className="source-action">
        <span className="eyebrow">04 / PUBLISH</span><h2>Remote delivery</h2>
        {!data.publishing.available ? <p className="banner warning">{data.publishing.reason ?? "Remote delivery is not configured."}</p> :
          <p className="tip">Open a ready candidate above to review the exact GitHub destination and draft pull request. A separate approval is required before any push.</p>}
        <p className="tip">No merge or deployment is available in this workspace.</p>
      </section>
    </div>}
    {reviewed && <DeskDialog title="Approve this exact local build?" busy={busy} onDismiss={() => setReviewed(null)}>
      <p>Revision {reviewed.revision} · Base <code>{reviewed.baseCommit}</code></p>
      <p>Patch digest <code>{reviewed.patchDigest}</code></p>
      <p>Files: {reviewed.paths.join(", ")}</p>
      <pre className="patch-view">{reviewed.patch}</pre>
      <p className="tip">Creates a Git candidate in an isolated local checkout. No tests, push, PR, merge, or deploy run.</p>
      {error && <p role="alert" className="banner error">{error}</p>}
      <div className="actions"><button type="button" className="button secondary" disabled={busy} onClick={() => setReviewed(null)}>Cancel</button>
        <button type="button" className="button primary" disabled={busy || !approved || reviewed.revision !== ticket.revision || !reviewed.patch} onClick={() => { if (canLeave()) void run(async () => {
          const result = await deliveryApi.build(reviewed); saveRun(result); setReviewed(null);
          if (result.status === "candidate-ready") setNotice("Candidate created locally; no tests or remote writes ran.");
        }); }}>Approve local build</button></div>
    </DeskDialog>}
  </details>;
}
