# Local MVP verification

- Production builds and TypeScript checks passed for both workspaces.
- Six backend tests cover token purpose and expiry, rotation/revocation,
  scope lifecycle and stale approval, invalid inputs and literal pagination,
  plus optional Ollama validation and fallback with mocked responses.
- HTTP smoke tests use a disposable account and SQLite database. Verified
  denied guest access, wrong credentials, real pagination/search,
  incomplete estimate rejection, editable draft, approval, exact Markdown
  export, stale revision conflict, refresh rotation and logout.
- In Chrome at 1440, 390, and 320 px, verified public/private navigation,
  sign-in, session restoration after reload, sample ticket editing,
  keyboard confirmation, approval, Markdown download, and logout, with
  no page-level horizontal overflow or uncaught browser errors.
- Inspected desktop and mobile screenshots; corrected narrow pagination
  layout and the unfocused skip link before rerunning the tests.
- Verified the one-command dev launcher through the actual sign-in route
  and proxied health endpoint.
- Not verified: physical devices, other browser engines, a real Ollama
  model installation, production hosting, or any external integrations.
  This release issues no outbound Asana messages or GitHub writes.

## Expanded workflow verification

- TypeScript and both production builds passed. Final backend suite: 18
  passing, no skipped tests. Asana, remote GitHub metadata, and Ollama use
  simulated responses; no live records or repositories were accessed.
- Verified Asana allowlisting, exact task snapshot preview, stale-revision
  rejection, explicit sending, and duplicate prevention after an uncertain
  write. Local Git QA used a synthetic checkout and a reviewed diff.
- Verified Word/PDF import/export, text attachments, image dimensions, WAV
  duration, blank/scanned PDF warning, and rejected mismatched signatures.
  Unavailable OCR/transcription produced a warning, not invented text.
- HTTP smoke exercised Word/PDF signatures, JWT, persisted pagination,
  scope lifecycle and Markdown export. Chrome at 1440, 390, and 320 px
  exercised tour, logout cancel/confirm, Email and WhatsApp paste,
  reviewed text, unread audio fallback, public/private routes and core review.
  Desktop also verified actual isolated candidate creation after confirmation,
  cancellation before confirmation, and local reviewer feedback. The source
  repository remained on main with its original file unchanged.
- The optional live Ollama model, live Asana/GitHub credentials, Legacy DOC
  conversion, OCR/transcription binaries, physical devices and other browser
  engines were not verified on this machine. Auto-generated code, arbitrary
  repo test execution and remote publication are not shipped in this build.

## Approval-gated release verification

The following supersedes earlier notes about which build features are shipped.

- Both type checks, both production builds, and all 27 backend tests passed.
  Publication tests simulate GitHub responses and verify Git's create-only
  branch behavior against a local bare repository, including refusal to
  overwrite an existing branch even when a fast-forward would be possible.
- The code-draft suite verifies that no source is sent before exact approval,
  that only selected, pinned files go to loopback, and that changes to other
  files are rejected. Generating a patch never edits or publishes the source.
- Linux runner fixtures exercised real no-network isolation, private HOME,
  read-only snapshots, command failure and timeout, and rejected stale or
  replayed approvals. Manual and automated QA are distinguishable.
- Real Chrome at 1440, 390, and 320 px passed the earlier intake and delivery
  workflow. A separate 390px browser test with mocked service responses
  exercises code proposal confirmation, editable patch handoff, test command
  approval, GitHub publication cancellation and use of the exact approval ID.
- Live Asana comments and live client GitHub draft PR publication require
  operator-configured authorized test targets and credentials. The above
  suites did not post to clients or mutate an external target.

### Actual temporary Ollama verification

Using the official verified Linux Ollama runtime and the local
qwen2.5-coder:1.5b model, an authenticated fictional ticket through the real
frontend proxy produced a validated three-option estimate draft. A separate
synthetic Git fixture verified real AI-generated code suggestions and isolated
candidate creation after a second explicit approval. The source checkout was
unchanged. No private tickets, client repos, credentials, or hosted model were
used in either run. The temporary processes were stopped; normal app use
still requires configuring a trusted local model.
