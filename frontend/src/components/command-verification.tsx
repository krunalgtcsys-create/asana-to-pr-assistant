"use client";

import { useEffect, useState } from "react";
import { verificationApi, type DeliveryRun, type VerificationPlan, type VerificationProfile } from "@/lib/connected-work";
import type { Ticket } from "@/types/ticket";
import { DeskDialog } from "./desk-dialog";

export function CommandVerification({ ticket, candidate, canLeave }: {
  ticket: Ticket; candidate: DeliveryRun; canLeave: () => boolean;
}) {
  const [opened, setOpened] = useState(false);
  const [choices, setChoices] = useState<{ available: boolean; profiles: VerificationProfile[]; reason?: string } | null>(null);
  const [profileId, setProfileId] = useState("");
  const [plan, setPlan] = useState<VerificationPlan | null>(null);
  const [confirmedResult, setConfirmedResult] = useState<VerificationPlan | null>(null);
  const [current, setCurrent] = useState(false);
  const [checking, setChecking] = useState<"plan" | "run" | "read" | null>(null);
  const [error, setError] = useState("");
  const usable = ticket.approvedRevision === ticket.revision && ticket.revision === candidate.revision;
  useEffect(() => {
    if (!opened) return;
    let live = true;
    setError("");
    void verificationApi.profiles(candidate).then((value) => { if (live) setChoices(value); }).catch((cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : "Couldn’t load approved check profiles.");
    });
    return () => { live = false; };
  }, [opened, candidate.id, candidate.candidateCommit]); // The API key is pinned to these two fields.

  const profile = choices?.profiles.find((value) => value.id === profileId) ?? choices?.profiles[0];
  const work = async (phase: "plan" | "run" | "read", action: () => Promise<VerificationPlan>) => {
    setChecking(phase); setError("");
    try {
      const result = await action();
      if (phase === "plan") { setPlan(result); setCurrent(true); }
      else {
        const previous = plan;
        setConfirmedResult(previous ? { ...previous, ...result } : result);
        setCurrent(false);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t verify the check result.");
      if (phase === "run") setCurrent(false);
    } finally { setChecking(null); }
  };
  const output = confirmedResult?.output ?? confirmedResult?.result?.output;

  return <details className="snapshot verification-command" onToggle={(event) => setOpened(event.currentTarget.open)}>
    <summary>Run approved verification</summary>
    {!error && !choices && <p className="tip" role="status">Checking available local profiles…</p>}
    {error && !current && <p className="banner error" role="alert">{error}</p>}
    {!usable && <p className="tip">Verification is closed for a candidate from an older or unapproved revision.</p>}
    {choices && !choices.available && <p className="tip">{choices.reason ?? "No separately approved verification profile is configured for this checkout."}</p>}
    {choices?.available && profile && usable && <div className="intake-form">
      <label>Approved verification profile <select disabled={!!checking} value={profile.id} onChange={(event) => setProfileId(event.target.value)}>
        {choices.profiles.map((value) => <option key={value.id} value={value.id}>{value.id}</option>)}
      </select></label>
      <div className="actions"><button type="button" className="button secondary compact" disabled={!!checking} onClick={() => {
        if (canLeave()) void work("plan", () => verificationApi.plan(candidate, profile.id));
      }}>Review verification plan</button></div>
    </div>}
    {confirmedResult && <section>
      <h3>Runner result: {confirmedResult.status}</h3>
      <p>Candidate <code>{confirmedResult.candidateCommit}</code> · profile <code>{confirmedResult.profileId}</code>
        {(confirmedResult.exitCode ?? confirmedResult.result?.exitCode) != null ? ` · exit ${confirmedResult.exitCode ?? confirmedResult.result?.exitCode}` : ""}</p>
      {output && <details><summary>View runner output</summary><pre className="patch-view">{output}</pre></details>}
    </section>}
    {plan && !current && <button type="button" className="button secondary compact" disabled={!!checking} onClick={() => void work("read", () => verificationApi.read(plan.id))}>Check stored verification result</button>}
    {plan && current && <DeskDialog title="Run this exact verification command?" busy={!!checking} onDismiss={() => setCurrent(false)}>
      <p>Scope r{plan.revision} · Candidate <code>{plan.candidateCommit}</code></p>
      <p>Profile <code>{plan.profileId}</code> · Time limit {Math.round(plan.timeoutMs / 1000)} seconds</p>
      <p>Executable <code>{plan.executable}</code></p>
      <p>Arguments <code>{JSON.stringify(plan.args)}</code></p>
      <p className="tip">Runs the configured command on the exact isolated candidate. No GitHub or Asana write is requested.</p>
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="button secondary" disabled={!!checking} onClick={() => setCurrent(false)}>Cancel</button>
        <button type="button" className="button primary" disabled={!!checking || !usable || plan.status !== "awaiting-approval" || plan.candidateCommit !== candidate.candidateCommit}
          onClick={() => void work("run", () => verificationApi.run(plan.id))}>{checking === "run" ? "Running approved check…" : "Approve verification run"}</button>
      </div>
    </DeskDialog>}
  </details>;
}
