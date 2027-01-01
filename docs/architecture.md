# Local-first architecture

One npm workspace contains a Next.js frontend and a modular NestJS API.
The frontend separates app routes, components, hooks, styles and API code.
The API separates controllers, DTOs, and services by module. BoS was a
structural reference only; this repository contains no BoS source or client data.

## Workflow

1. Paste a ticket, email or WhatsApp thread; explicitly review selected
   Word/PDF/media extracts, or import an allowlisted Asana snapshot.
2. Analyze with a local model or start from a clearly labeled editable
   template. Review source evidence, the three estimate options, and the
   unsent suggested response. An approved scope is an immutable revision.
3. Record separate client estimate acceptance. Pin the base commit of a
   configured checkout. An optional local-model drafting action binds the
   exact files and model to a separate user confirmation.
4. Inspect the draft or provide a patch. Confirm the exact approved scope,
   base and patch digest before creating an isolated candidate commit.
5. Run a separately approved fixed verification profile in a no-network,
   read-only snapshot; keep automated results separate from manual QA.
6. Optionally publish the verified candidate to an allowlisted private GitHub
   repository. Preview and confirm exact candidate, QA, new feature branch,
   base and draft PR text. Verify remote branch SHA and PR before claiming success.
7. Record review feedback and closeout locally. Asana comment publication has
   its own independently confirmed destination and payload.

## Trust boundaries

- Default deployment is loopback-only and single owner. The API—not the
  frontend—verifies authentication and state transitions.
- Client material, repository files and model output are untrusted evidence.
  They cannot grant permission, send a message, or choose an executable.
- Approved scope, client acceptance, local model drafting, patch application,
  test execution, Asana send and GitHub publication are different actions.
  Scope or base changes invalidate dependent approvals; remote writes fail
  closed when outcome or destination cannot be verified.
- Tokens remain on the backend and GitHub publishing uses a stripped-down
  isolated transport; a model or test process never receives them.
  No hosted model, forced replacement, merge or deployment is available.
- SQLite sidecars and delivery artifacts belong to private local storage.
  Company-user OAuth provisioning, team RBAC, and always-on production
  hosting are outside this single-owner release.

## Acceptance checks

Verify signed-out access, invalid credentials, session renewal/logout,
pagination, first-login tour, intake and attachment source review, old
revision rejection, selected estimate export, local patch approval and scope
isolation, exact test command approval, and verified destination handling.
Use only authorized test workspaces for live integration verification.
