# Local backend

Requires Node 24+. No owner is shipped. Choose your own password (12+ characters) and configure your machine before starting:

```bash
export ASANA_OWNER_EMAIL='your-email@example.com'
IFS= read -rs -p 'Choose your local password: ' asana_password; printf '\n'
export ASANA_OWNER_PASSWORD_HASH="$(printf '%s\n' "$asana_password" | node scripts/password-hash.cjs)"
unset asana_password
npm run dev
```

The API binds only to 127.0.0.1:4321. /api/health is available to local readiness checks; ticket endpoints require a short-lived access JWT. Refresh uses a rotating HTTP-only cookie. The app never prints credentials. If the environment is not configured, login remains disabled. For local shell restarts, use your own private env loader and do not commit its file. ASANA_DB_PATH can point to private storage (default .data/tickets.sqlite inside backend). ASANA_JWT_SECRET is optional; generated local signing material is persisted if omitted. Enable ASANA_SECURE_COOKIES=true behind a locally controlled HTTPS proxy. No external integration is enabled.

Optional local analysis: set `ASANA_OLLAMA_MODEL` to an already-installed model on localhost. Only the current ticket is sent to `127.0.0.1:11434` (no credentials). Configure a local-only model, not an Ollama cloud model. Analysis times out after 160 seconds; unavailable or invalid model output falls back to a labeled editable template. No model is downloaded by the app. Without the variable, no model call is made.
