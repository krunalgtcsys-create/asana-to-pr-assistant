"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ticketsApi, sampleTicket } from "@/lib/tickets";
import type { User } from "@/lib/auth";
import { useWorkbench } from "@/hooks/use-workbench";
import { phase, type SourceType, type Ticket, type TicketInput } from "@/types/ticket";
import { ScopeEditor } from "./scope-editor";
import { DeskDialog } from "./desk-dialog";
import { WorkspaceTour } from "./workspace-tour";
import { AsanaIntake } from "./intake-sources";
import { AttachmentEvidence, attachmentMetadata, type IntakeAttachment } from "./attachment-evidence";
import { AsanaTicket } from "./asana-ticket";
import { Delivery } from "./delivery";
import { ReviewCloseout } from "./review-closeout";
import { documentApi } from "@/lib/connected-work";

type View = "inbox" | "intake" | "ticket";
const steps = ["Capture", "Review", "Approve", "Export"];

function StateLabel({ ticket }: { ticket: Ticket }) {
  return <span className={`state ${phase(ticket).toLowerCase().replace(" ", "-")}`}>{phase(ticket)}</span>;
}

const sourceLabels: Record<SourceType | "asana", string> = { manual: "Paste ticket", document: "Document", email: "Email paste", whatsapp: "WhatsApp paste", asana: "Asana" };

function Intake({ busy, onSave, onTicket }: { busy: boolean; onSave: (data: TicketInput) => Promise<void>; onTicket: (ticket: Ticket) => void }) {
  const [mode, setMode] = useState<SourceType | "asana">("manual");
  const [description, setDescription] = useState("");
  const [rows, setRows] = useState<IntakeAttachment[]>([]);
  const [note, setNote] = useState("");
  return <section className="panel intake-panel" aria-labelledby="intake-title">
    <span className="eyebrow">01 / CAPTURE</span>
    <h1 id="intake-title">Start from the source.</h1>
    <p className="muted">Bring in a request. Nothing is posted or approved at intake.</p>
    <div className="mode-picker" role="group" aria-label="Intake source">
      {([
        ["manual", "Paste ticket"], ["email", "Paste email"], ["whatsapp", "Paste WhatsApp"], ["document", "Upload Word/PDF"], ["asana", "Import from Asana"],
      ] as const).map(([value, label]) =>
        <button key={value} type="button" aria-pressed={mode === value} className="button secondary compact" disabled={busy} onClick={() => setMode(value)}>{label}</button>
      )}
    </div>
    {mode === "asana" ? <AsanaIntake onTicket={onTicket} /> :
      <form className="intake-form" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const value = (name: string) => String(form.get(name) ?? "").trim();
        void onSave({ title: value("title"), project: value("project"), description: description.trim(), comments: value("comments"), sourceType: mode, attachmentNotes: attachmentMetadata(rows) });
      }}>
        {(mode === "email" || mode === "whatsapp") && <p className="tip">Copy only the relevant {mode === "email" ? "email thread" : "WhatsApp messages"}. This app does not connect to or send anything through {mode === "email" ? "email" : "WhatsApp"}.</p>}
        <div className="fields-two">
          <label>Ticket title <input name="title" required maxLength={180} placeholder="Optional cancellation feedback" /></label>
          <label>Project <input name="project" required maxLength={120} placeholder="Sample App" /></label>
        </div>
        <label>{mode === "email" ? "Email message or thread" : mode === "whatsapp" ? "WhatsApp messages" : "Original request"}
          <textarea name="description" required maxLength={30000} rows={6} value={description} onChange={(event) => { setDescription(event.target.value); setNote(""); }} placeholder="Paste or write the request for review…" /></label>
        <label>Comments <span className="optional">Optional</span><textarea name="comments" maxLength={30000} rows={5} placeholder="Include the date and author when available." /></label>
        {note && <p role="status" className="banner warning">{note}</p>}
        <AttachmentEvidence rows={rows} setRows={setRows} disabled={busy} onInsert={(text) => {
          const combined = [description.trim(), text.trim()].filter(Boolean).join("\n\n");
          if (combined.length > 30000) { setNote("The text would exceed the request limit. Copy a shorter excerpt from its preview."); return; }
          setDescription(combined);
          setNote("Extracted text inserted. Review and edit it before capturing.");
        }} />
        <div className="actions"><button type="submit" className="button primary" disabled={busy}>{busy ? "Saving…" : "Capture ticket →"}</button></div>
      </form>}
  </section>;
}

export function Workbench({ user, onLogout, authPending, authError }: { user: User; onLogout: () => Promise<void>; authPending: boolean; authError: string }) {
  const desk = useWorkbench();
  const [view, setView] = useState<View>("inbox");
  const [filter, setFilter] = useState("");
  const [modal, setModal] = useState<"tour" | "logout" | null>(null);
  const [logoutRequested, setLogoutRequested] = useState(false);
  const preferenceKey = `scope-desk:tour-v1:${user.id}`;
  useEffect(() => {
    try { if (window.localStorage.getItem(preferenceKey) !== "seen") setModal("tour"); }
    catch { setModal("tour"); }
  }, [preferenceKey]);
  const dismissTour = () => {
    try { window.localStorage.setItem(preferenceKey, "seen"); } catch { /* Browser storage may be unavailable. */ }
    setModal(null);
  };

  const main = useRef<HTMLElement>(null);
  const lastView = useRef<View>("inbox");
  const dirty = useRef(false);
  const setDirty = useCallback((value: boolean) => { dirty.current = value; }, []);
  const canLeave = () => !dirty.current || window.confirm("Discard unsaved scope edits?");
  const startTicket = () => { if (canLeave()) setView("intake"); };
  const busy = Boolean(desk.pending) || authPending;
  const active = desk.active;
  const confirmLogout = async () => {
    setLogoutRequested(true);
    try { await onLogout(); } finally { setLogoutRequested(false); }
  };
  const { items, total, page, pageSize } = desk.result;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const changePage = (next: number) => desk.refresh(next, desk.query, pageSize);
  const returnToInbox = () => { if (canLeave()) { setView("inbox"); void changePage(page); } };

  useEffect(() => {
    if (lastView.current !== view) main.current?.focus();
    lastView.current = view;
  }, [view]);

  const create = (data: TicketInput) => desk.run("create", async () => {
    if (!data.title || !data.project || !data.description) throw new Error("Enter a title, project, and original request.");
    desk.select(await ticketsApi.create(data));
    setView("ticket");
  });
  const open = (id: string) => desk.run("open", async () => {
    desk.select(await ticketsApi.get(id));
    setView("ticket");
  });

  return (
    <div className="desk">
      <header className="topbar">
        <button className="identity" disabled={busy} onClick={returnToInbox}>
          <span className="mark" aria-hidden="true">S<span>↗</span></span>
          <span>Scope Desk<small>ASANA-TO-PR ASSISTANT</small></span>
        </button>
        <nav aria-label="Workspace">
          <button className="link-button" disabled={busy} aria-current={view === "inbox" ? "page" : undefined} onClick={returnToInbox}>Tickets</button>
          <button className="button primary compact" disabled={busy} onClick={startTicket}>+ New ticket</button>
        </nav>
        <div className="profile"><span className="local-tag" title={user.email}><i aria-hidden="true" /> Local workspace</span><button type="button" className="link-button compact tour-trigger" disabled={busy} onClick={() => setModal("tour")}>Tour</button><button type="button" className="link-button compact" disabled={busy} onClick={() => { if (canLeave()) setModal("logout"); }}>{authPending ? "Signing out…" : "Sign out"}</button></div>
      </header>
      <main id="main" tabIndex={-1} className="main" ref={main}>
        {authError && <p className="banner error" role="alert">{authError}</p>}
        {desk.error && <div className="banner error" role="alert">{desk.error} <button className="button secondary compact" disabled={busy} onClick={() => active && view === "ticket" ? (canLeave() ? void open(active.id) : undefined) : void changePage(page)}>{active && view === "ticket" ? "Reload ticket" : "Retry API"}</button></div>}
        {desk.pending && desk.pending !== "inbox" && <p className="sr-only" role="status">Working on {desk.pending}…</p>}
        {desk.notice && <p className="banner success" role="status">{desk.notice}</p>}
        {view === "inbox" && <>
          <section className="hero">
            <div className="hero-copy">
              <span className="eyebrow hero-kicker"><span aria-hidden="true">◉</span> THE TICKET WORKBENCH</span>
              <h1>Get the scope<br/> <em>before the code.</em></h1>
              <p>Capture the request, inspect the evidence, and approve exactly what should be built.</p>
              <div className="actions">
                <button className="button primary" disabled={busy} onClick={startTicket}>Capture a ticket →</button>
                <button className="button hero-secondary" disabled={busy} onClick={() => void create(sampleTicket)}>{desk.pending === "create" ? "Opening…" : "Try example"}</button>
              </div>
            </div>
            <div className="blueprint" aria-hidden="true">
              <span>LOCAL REVIEW / 01</span>
              <svg viewBox="0 0 270 145" fill="none">
                <path d="M15 125h238M26 118V26h80v92M112 50h54m-20-14 20 14-20 14m29-44h61v99h-61z" stroke="currentColor" strokeWidth="2"/>
                <path d="M42 47h47m-47 18h34m-34 18h43m104-28 10 10 22-24m-31 45h30" stroke="currentColor" strokeWidth="2"/>
                <circle cx="26" cy="26" r="4" fill="currentColor"/><circle cx="236" cy="119" r="4" fill="currentColor"/>
              </svg>
              <span>RAW REQUEST <b>→</b> REVIEWED SCOPE</span>
            </div>
          </section>
          <section className="panel ledger" aria-labelledby="ledger-title">
            <div className="ledger-head">
              <div><span className="eyebrow">WORK QUEUE</span><h2 id="ledger-title">Tickets <span className="count">{total}</span></h2></div>
              <form className="filters" onSubmit={(event) => { event.preventDefault(); void desk.refresh(1, filter.trim(), pageSize); }}>
                <label className="sr-only" htmlFor="ticket-search">Find tickets</label>
                <input id="ticket-search" type="search" maxLength={100} placeholder="Find tickets" value={filter} onChange={(event) => setFilter(event.target.value)} />
                <button type="submit" className="button secondary compact" disabled={busy}>Search</button>
                <button type="button" className="button secondary compact" disabled={busy} onClick={() => { setFilter(""); void desk.refresh(1, "", pageSize); }}>Clear</button>
              </form>
            </div>
            {desk.pending === "inbox" ? <p className="empty" role="status">Loading tickets…</p> :
              items.length === 0 ? <p className="empty">{desk.error ? "Ticket list unavailable." : desk.query ? "No tickets match that search." : "No tickets yet. Capture a request or start with the example."}</p> :
              <ul className="queue">
                {items.map((ticket) => <li key={ticket.id}>
                  <button className="queue-row" disabled={busy} onClick={() => void open(ticket.id)}>
                    <span className="row-symbol" aria-hidden="true">↳</span>
                    <span className="row-main"><strong>{ticket.title}</strong><small>{ticket.project}</small></span>
                    <StateLabel ticket={ticket} /><span aria-hidden="true">→</span>
                  </button>
                </li>)}
              </ul>}
            <div className="pagination" aria-label="Ticket pagination">
              <span aria-live="polite">{total ? `${(page - 1) * pageSize + 1}–${Math.min(total, page * pageSize)} of ${total}` : "0 tickets"}</span>
              <label>Rows <select value={pageSize} disabled={busy} onChange={(event) => void desk.refresh(1, desk.query, Number(event.target.value))}>
                {[5, 10, 20].map((size) => <option key={size} value={size}>{size}</option>)}
              </select></label>
              <button className="button secondary compact" type="button" disabled={busy || page <= 1} onClick={() => void changePage(page - 1)}>Previous</button>
              <span>Page {page} of {pageCount}</span>
              <button className="button secondary compact" type="button" disabled={busy || page >= pageCount} onClick={() => void changePage(page + 1)}>Next</button>
            </div>
          </section>
        </>}
        {view === "intake" && <>
          <button className="back link-button" disabled={busy} onClick={returnToInbox}>← All tickets</button>
          <Intake busy={busy} onSave={async (data) => { await create(data); }} onTicket={(ticket) => { desk.select(ticket); setView("ticket"); }} />
        </>}
        {view === "ticket" && active && <>
          <button className="back link-button" disabled={busy} onClick={returnToInbox}>← All tickets</button>
          <section className="ticket-head">
            <div><span className="eyebrow">{active.project} / R{active.revision}</span><h1>{active.title}</h1></div>
            <StateLabel ticket={active} />
          </section>
          <ol className="timeline" aria-label="Ticket progress">
            {steps.map((step, index) => {
              const current = active.approvedRevision === active.revision ? 3 : active.scope ? 1 : 0;
              return <li key={step} aria-current={index === current ? "step" : undefined} className={index <= current ? "reached" : ""}><span>{index + 1}</span>{step}</li>;
            })}
          </ol>
          <div className="review-grid">
            <aside className="panel evidence">
              <span className="eyebrow">SOURCE ON RECORD</span><h2>Evidence</h2>
              {active.sourceType && <p className="tip">Source: {sourceLabels[active.sourceType]}</p>}
              <section className="source"><h3><span>01</span> Original request</h3><p>{active.description}</p></section>
              <section className="source"><h3><span>02</span> Comments</h3><p>{active.comments || "No comments supplied."}</p></section>
              {!!active.attachmentNotes?.length && <section className="source"><h3><span>03</span> Attachment evidence</h3>
                <ol className="source-attachments">{active.attachmentNotes.map((entry, index) => <li key={index}><strong>{entry.name}</strong> · {entry.status === "reviewed" ? "Reviewed note" : "Unread" }<p>{entry.note || "No note recorded."}</p></li>)}</ol>
              </section>}
              <p className="tip">Check each draft statement against the source before approval.</p>
            </aside>
            {active.scope ?
              <ScopeEditor
                key={`${active.id}:${active.revision}`}
                ticket={active} busy={busy} onDirtyChange={setDirty}
                onSave={(scope) => desk.run("save", async () => { desk.select(await ticketsApi.save(active.id, active.revision, scope)); desk.setNotice("Scope revision saved."); })}
                onApprove={() => desk.run("approve", async () => { desk.select(await ticketsApi.approve(active.id, active.revision)); desk.setNotice("Scope approved. Nothing was sent or published."); })}
                onDownload={(format) => desk.run("export", async () => {
                  if (format === "md") await ticketsApi.download(active);
                  else await documentApi.download(active, format);
                  desk.setNotice(`${format === "md" ? "Markdown" : format.toUpperCase()} export started.`);
                })}
              /> :
              <section className="panel draft no-draft">
                <span className="eyebrow">02 / REVIEW</span><h2>Turn evidence into a draft.</h2>
                <p className="muted">Generate an editable local draft with requirements, open questions, and three scope options. The source of the draft is labeled. Add and verify details before approval.</p>
                <button className="button primary" disabled={busy} onClick={() => void desk.run("analyze", async () => { desk.select(await ticketsApi.analyze(active.id, active.revision)); })}>
                  {desk.pending === "analyze" ? "Preparing draft…" : "Generate scope draft →"}
                </button>
              </section>}
          </div>
          <AsanaTicket key={active.id} ticket={active} onTicket={desk.select} canLeave={canLeave} />
          <Delivery key={active.id} ticket={active} canLeave={canLeave} />
          <ReviewCloseout key={active.id} ticket={active} canLeave={canLeave} />
        </>}
      </main>
      {modal === "tour" && <WorkspaceTour onDismiss={dismissTour} />}
      {modal === "logout" && <DeskDialog title="Sign out of Scope Desk?" busy={authPending || logoutRequested} onDismiss={() => setModal(null)}>
        <p>Saved tickets and scope revisions will remain in the local workspace.</p>
        {authError && <p className="banner error" role="alert">{authError}</p>}
        <div className="actions">
          <button type="button" className="button secondary" disabled={authPending || logoutRequested} onClick={() => setModal(null)}>Cancel</button>
          <button type="button" className="button primary" disabled={authPending || logoutRequested} onClick={() => void confirmLogout()}>{authPending || logoutRequested ? "Signing out…" : "Confirm sign out"}</button>
        </div>
      </DeskDialog>}
      <footer><span>SCOPE DESK / LOCAL PILOT</span><span>External actions require separate approval.</span></footer>
    </div>
  );
}
