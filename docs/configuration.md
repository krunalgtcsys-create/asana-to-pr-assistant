# Optional local connectors

Put values in the ignored workspace-root `.env.local` after running owner
setup. Use credentials issued only for workspaces and repositories you are
authorized to use. Do not paste them in tickets, source code or chat. These
features are disabled without the required configuration.

| Variable | Purpose |
| --- | --- |
| ASANA_ALLOWED_PROJECTS | Comma-separated exact numeric project IDs. |
| ASANA_PAT | Optional Asana API token; prefer a dedicated restricted account or otherwise permission-scoped credential. |
| ASANA_ALLOW_WRITE | Set to true only when approved Asana comment posting is needed. Each comment still requires its own confirmation. |
| ASANA_GITHUB_REPOS | Comma-separated exact owner/repository names for read-only branch preview. |
| ASANA_GITHUB_TOKEN | Optional fine-grained read token for private GitHub repositories. No publish permissions needed. |
| ASANA_DELIVERY_CHECKOUTS | Colon-separated exact absolute local Git checkout paths. A GitHub mapping needs a local checkout with matching origin. Only named, committed local branches are used. |
| ASANA_DB_PATH | Optional private directory/path for the local SQLite database. Keep its sidecars and delivery artifacts out of source control. |
| ASANA_OLLAMA_MODEL | Optional exact installed local Ollama model. Without it the editor uses a clearly labeled starter template. |
| ASANA_OLLAMA_CODING_MODEL | Optional exact installed local coding model (falls back to ASANA_OLLAMA_MODEL). The assistant cannot send source until the exact file, base, revision and model proposal is approved. |
| ASANA_TEST_PROFILES_JSON | Absolute path to a chmod-600 configuration file for fixed verification profiles. Unconfigured commands cannot run. |
| ASANA_GITHUB_ALLOW_WRITE | Draft PR publication opt-in; requires separate approval even when enabled. |
| ASANA_GITHUB_WRITE_REPOSITORIES | Comma-separated exact owner/repo names, only for authorized private repositories. Separate from the read-only allowlist. |
| ASANA_GITHUB_WRITE_TOKEN | Dedicated fine-grained token with only the target repository's required contents and pull request access. Never expose to model, browser or runner. |
| ASANA_GITHUB_REQUIRED_CHECKS | Named QA checks required for publication (default Tests). |

## Document and media processing

PDF extraction uses local Poppler tools. Office conversion is optional and
requires a compatible isolated LibreOffice Writer setup; missing prerequisites
fail closed. Media is never sent to a hosted transcriber. If the configured
offline processor is unavailable or cannot extract reliable content, open the
file yourself and enter a reviewed excerpt, transcript or description.
Do not include executable attachments or secrets. Unread files are explicitly
marked as unavailable evidence.

## Asana safety and publication

A remote comment and a local estimate are different actions. Review the
immutable draft, its destination task and the current revision before
confirming. If the response times out after a send attempt, check the actual
Asana task before trying another request; the original action cannot be
replayed. The app does not post files or change Asana task status. Read-only branch
verification does not grant repository write access. To publish, configure
the separate write token and exact private repository allowlist, record
commit-bound QA evidence, review the stored new feature branch and draft PR,
then confirm. Do not retry a partial/uncertain action without reconciliation.

The three choices are AI Estimate, Medium, and Higher. A working local model
can suggest a range, basis, and unsent client reply per option. AI-assisted time
includes engineering, review, and checks; it is not model runtime or a
guaranteed quote. Without a local model, the first option remains editable and
honestly marked as not estimated. Unread evidence never supports an estimate.

When available, enable isolated OCR with `ASANA_DOCUMENT_OCR=true`. Configure
`ASANA_WHISPER_MODEL` with the absolute location of an approved downloaded
Whisper model; an offline Whisper executable, FFmpeg, and a working sandbox are
required for transcription. No model or program downloads occur through intake.

## Verification profiles

Set an absolute owner-readable/writable-only path for ASANA_TEST_PROFILES_JSON.
Example (substitute your approved checkout and fixed executable):

```json
[
  {
    "id": "syntax-test",
    "checkout": "/path/to/approved/local/checkout",
    "executable": "/usr/bin/node",
    "args": ["--test", "test/example.test.js"],
    "timeoutMs": 15000
  }
]
```

The runner reconstructs a bounded read-only snapshot of the exact candidate,
uses a fresh temporary home, and fails closed if the no-network sandbox can't
start. It does not download dependencies or mount user caches; commands must
be deliberately compatible with the sandbox.
