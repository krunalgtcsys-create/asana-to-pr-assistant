"use client";

import { useState } from "react";
import type { DeliveryRun, QaCheck } from "@/lib/connected-work";

const emptyCheck = (): QaCheck => ({ name: "", status: "not-run", evidence: "" });
const qaStatus = { passed: "Passed", failed: "Failed", blocked: "Blocked", "not-run": "Not run" };

export function QaEvidence({ candidate, busy, onSave, onDownload }: {
  candidate: DeliveryRun; busy: boolean; onSave: (checks: QaCheck[]) => void; onDownload: (type: "artifact" | "patch") => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [checks, setChecks] = useState<QaCheck[]>(candidate.qa?.checks ?? [emptyCheck()]);
  const edit = (index: number, change: Partial<QaCheck>) => setChecks((previous) =>
    previous.map((row, current) => current === index ? { ...row, ...change } : row)
  );
  return <>
    {candidate.qa && <details>
      <summary>Recorded QA checks</summary>
      <p className="tip">Operator-attested evidence, not tests run by this tool.</p>
      <ul className="action-list">{candidate.qa.checks.map((check, index) => <li key={index}><strong>{check.name} · {qaStatus[check.status]}</strong><p>{check.evidence || "No evidence entered."}</p></li>)}</ul>
    </details>}
    <div className="actions">
      <button type="button" className="button secondary compact" disabled={busy} onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>{expanded ? "Hide QA form" : "Record QA checks"}</button>
      <button type="button" className="button secondary compact" disabled={busy} onClick={() => onDownload("artifact")}>Download QA package</button>
      <button type="button" className="button secondary compact" disabled={busy} onClick={() => onDownload("patch")}>Download candidate patch</button>
    </div>
    {expanded && <form className="intake-form" onSubmit={(event) => {
      event.preventDefault();
      if (checks.some((check) => !check.name.trim())) return;
      onSave(checks.map((check) => ({ ...check, name: check.name.trim(), evidence: check.evidence.trim() })));
    }}>
      <p className="tip">Record the genuine results from manual or external verification. Leave an unchecked check marked Not run.</p>
      {checks.map((check, index) => <fieldset className="snapshot qa-row" key={index}>
        <legend>Check {index + 1}</legend>
        <div className="fields-two"><label>Check name <input required maxLength={100} value={check.name} onChange={(event) => edit(index, {name: event.target.value})}/></label>
          <label>Result <select value={check.status} onChange={(event) => edit(index, {status: event.target.value as QaCheck["status"]})}>
            {Object.entries(qaStatus).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label></div>
        <label>Evidence <textarea rows={2} maxLength={1000} value={check.evidence} onChange={(event) => edit(index, {evidence: event.target.value})}/></label>
        {checks.length > 1 && <button type="button" className="button secondary compact" disabled={busy} onClick={() => setChecks((previous) => previous.filter((_, position) => index !== position))}>Remove check {index + 1}</button>}
      </fieldset>)}
      <div className="actions">
        <button type="button" className="button secondary compact" disabled={busy || checks.length >= 15} onClick={() => setChecks((previous) => [...previous, emptyCheck()])}>Add check</button>
        <button type="submit" className="button primary compact" disabled={busy}>Save QA evidence</button>
      </div>
    </form>}
  </>;
}
