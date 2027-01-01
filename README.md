# Scope Desk | Asana-to-PR Assistant

Local-first workspace for reviewing a ticket, drafting a scope and effort,
approving a specific revision, and preparing a delivery handoff. Next.js and
NestJS live in the same checkout. See [architecture](docs/architecture.md).

## Run locally

Requires Node.js 24 and npm. From this repository:

```bash
nvm use
npm ci
npm run setup:owner
npm run dev
```

Open [Scope Desk](http://127.0.0.1:4320/). Sign in with the credentials you set
locally. A tour opens on first sign-in in that browser; replay it from **Tour**.
The setup saves only a salted hash in ignored `.env.local`. Ctrl+C stops both
servers. Keep ports 4320 and 4321 on loopback. The workspace is single-owner;
it is not configured or approved as a public multi-tenant service.

## Intake, approvals, and delivery

- Paste a manual ticket, email, or WhatsApp thread. Add attachments separately,
  inspect their results, and use confirmed text as evidence. Email and WhatsApp
  are copy-paste only: they do not connect to either service or send replies.
- A document preview does not create a ticket. Add source material only
  after reading it. DOCX and searchable PDF are processed locally. Legacy DOC
  needs a compatible LibreOffice Writer and isolated converter. Missing OCR,
  an unclear scan, or unavailable audio/video transcription requires manual
  evidence. Supported media and local-only requirements are in [configuration](docs/configuration.md).
- Scope approval is internal and applies to one revision. Document or Asana
  evidence is untrusted; it cannot execute code or authorize an external action.
  You can export Markdown, DOCX, or PDF. Review the file before sharing it.
- For Asana, preview a task from a configured project, then deliberately import
  the snapshot. Refreshing a changed snapshot creates a new review revision.
  Stage an exact comment and separately confirm it to send. Incoming content,
  estimate approval, and saving a draft never submit any comment.
- Pin a configured local checkout and base branch. A GitHub URL can be verified
  online in read-only mode and paired to a matching local checkout. Record
  client estimate acceptance separately. With a configured local coding model,
  choose exact files at the pinned commit, then approve a draft request before
  their content is shared with that local model. Alternatively provide your own
  unified patch. Review the exact patch and separately approve its revision,
  base commit, and fingerprint. The application creates a candidate in a
  separate clone; it never alters the mapped checkout.
- Review the candidate diff and download the patch/QA handoff. With an approved
  sandbox profile, separately confirm running its exact fixed command on the
  candidate. Operator-attested QA is recorded separately. An unrun check
  is not a pass.
- Draft PR publication is disabled by default. When configured for an authorized
  private GitHub repository, the operator reviews the exact candidate, passing
  QA evidence, new feature branch, base branch and PR text before confirming a
  create-only push and draft PR. The app verifies the remote commit and PR; it
  never replaces an existing branch, merges, or deploys.
- Classify feedback as an agreed-scope bug, new scope, or clarification, and
  record actual effort, evidence, and lessons. Closeout is local-only and
  does not close an Asana task.

## Checks

```bash
npm run typecheck
npm test
npm run build
bash scripts/test-local.sh
```

Run the last command only with the preview stopped; it starts its own disposable
account and database. The browser suite uses local Chrome. See [QA notes](docs/qa.md).
