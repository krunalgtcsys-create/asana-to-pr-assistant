"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { login, logout, onSessionExpired, restoreSession, type User } from "@/lib/auth";
import { Workbench } from "./workbench";

type Check = "checking" | "signed-out" | "verified" | "offline";

function GateStatus({ children }: { children: React.ReactNode }) {
  return <main id="main" className="main"><section className="panel gate-status"><span className="eyebrow">PRIVATE WORKSPACE</span>{children}</section></main>;
}

export function SessionGate({ route }: { route: "login" | "workspace" }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [check, setCheck] = useState<Check>("checking");
  const [pending, setPending] = useState<"login" | "logout" | null>(null);
  const [error, setError] = useState("");
  const restore = useCallback(async () => {
    setError("");
    setCheck("checking");
    try {
      const session = await restoreSession();
      setUser(session?.user ?? null);
      setCheck(session ? "verified" : "signed-out");
    } catch {
      setUser(null);
      setCheck("offline");
    }
  }, []);

  useEffect(() => {
    const off = onSessionExpired(() => {
      setUser(null);
      setCheck("signed-out");
    });
    void restore();
    return off;
  }, [restore]);

  useEffect(() => {
    if (route === "workspace" && check === "signed-out") router.replace("/login");
    if (route === "login" && check === "verified") router.replace("/workspace");
  }, [check, route, router]);

  if (route === "workspace") {
    if (check === "verified" && user) return <Workbench
      user={user} authPending={pending === "logout"} authError={error}
      onLogout={async () => {
        setPending("logout");
        setError("");
        try { await logout(); setUser(null); setCheck("signed-out"); }
        catch { setError("Couldn’t sign out. Check the backend and retry."); }
        finally { setPending(null); }
      }}
    />;
    if (check === "offline") return <GateStatus>
      <h1>Workspace unavailable</h1>
      <p className="banner error" role="alert">Couldn’t verify your session. Start the local API and retry.</p>
      <div className="actions"><button className="button primary" onClick={() => void restore()}>Retry session</button><Link className="button secondary" href="/login">Go to sign in</Link></div>
    </GateStatus>;
    return <GateStatus><p className="muted" role="status">{check === "signed-out" ? "Opening sign in…" : "Checking your local session…"}</p></GateStatus>;
  }

  if (check === "verified") return <GateStatus><p className="muted" role="status">Opening your workspace…</p></GateStatus>;

  return <main className="login-shell" id="main">
    <section className="login-note" aria-label="About Scope Desk">
      <span className="eyebrow hero-kicker">ASANA-TO-PR ASSISTANT</span>
      <h1>Get the scope<br/><em>before the code.</em></h1>
      <p>A local workbench for clear requirements and deliberate approvals.</p>
    </section>
    <section className="panel login-form" aria-labelledby="sign-in-heading">
      <span className="eyebrow">PRIVATE WORKSPACE</span>
      <h2 id="sign-in-heading">Sign in</h2>
      {check === "checking" ? <p className="muted" role="status">Checking your local session…</p> :
        <form className="intake-form" onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setPending("login");
          setError("");
          try {
            setUser(await login(String(form.get("email")).trim(), String(form.get("password"))));
            setCheck("verified");
          } catch (cause) {
            setError(cause instanceof Error && cause.message !== "Failed to fetch" ? cause.message : "Couldn’t reach the local backend.");
          } finally { setPending(null); }
        }}>
          {(error || check === "offline") && <p className="banner error" role="alert">{error || "Couldn’t reach the local backend. Start the API and retry."}</p>}
          <label>Email <input name="email" type="email" autoComplete="username" required disabled={pending === "login"} /></label>
          <label>Password <input name="password" type="password" autoComplete="current-password" required disabled={pending === "login"} /></label>
          <div className="actions">
            <button type="submit" className="button primary" disabled={pending === "login"}>{pending === "login" ? "Signing in…" : "Sign in →"}</button>
            {check === "offline" && <button type="button" className="button secondary" disabled={pending === "login"} onClick={() => void restore()}>Retry session</button>}
          </div>
        </form>}
    </section>
  </main>;
}
