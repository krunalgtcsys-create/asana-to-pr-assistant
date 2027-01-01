"use client";

import { useState } from "react";
import { DeskDialog } from "./desk-dialog";

const tour = [
  { title: "Capture what was actually requested", label: "CAPTURE", text: "Paste a ticket, email or WhatsApp thread. Review attachment notes or an Asana preview before you save a local snapshot.", example: "Inbox → New ticket → Choose source" },
  { title: "Separate evidence from the draft", label: "REVIEW", text: "Compare the source with the proposed requirements, open questions, and acceptance criteria. Edit the draft whenever it says more than the evidence supports.", example: "Evidence panel → Generate scope draft → Edit details" },
  { title: "Approve a specific revision", label: "APPROVE", text: "Choose one of the three scope options, add its effort, and save the revision. Review its exact scope before approving. New edits require a fresh approval.", example: "Select scope → Save revision → Review approval" },
  { title: "Export when you’re ready", label: "EXPORT", text: "Download your reviewed scope, or use the Delivery workbench to review an exact local patch. Any available Asana send is separate and requires explicit confirmation.", example: "Download scope · Review local build · Approve exact action" },
];

export function WorkspaceTour({ onDismiss }: { onDismiss: () => void }) {
  const [index, setIndex] = useState(0);
  const step = tour[index];
  return <DeskDialog title={step.title} onDismiss={onDismiss}>
    <p className="eyebrow">WORKSPACE TOUR · {index + 1} / {tour.length} · {step.label}</p>
    <p>{step.text}</p>
    <p className="tour-example">{step.example}</p>
    <div className="actions">
      <button type="button" className="button secondary" onClick={onDismiss}>Dismiss tour</button>
      {index > 0 && <button type="button" className="button secondary" onClick={() => setIndex(index - 1)}>Back</button>}
      <button type="button" className="button primary" onClick={() => index === tour.length - 1 ? onDismiss() : setIndex(index + 1)}>{index === tour.length - 1 ? "Finish tour" : "Next step →"}</button>
    </div>
  </DeskDialog>;
}
