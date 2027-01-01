export type User = { id: string; email: string };
type Session = { accessToken: string; expiresIn: number; user: User };

let session: Session | null = null;
let generation = 0;
let refreshing: Promise<Session | null> | null = null;
const expiredEvent = "scope-desk:expired";

function accept(data: Session, expectedGeneration: number) {
  if (expectedGeneration !== generation) return null;
  session = data;
  return data;
}

export function onSessionExpired(callback: () => void) {
  window.addEventListener(expiredEvent, callback);
  return () => window.removeEventListener(expiredEvent, callback);
}
function expire() {
  generation += 1;
  session = null;
  window.dispatchEvent(new Event(expiredEvent));
}

export function refreshSession(): Promise<Session | null> {
  if (!refreshing) {
    const expectedGeneration = generation;
    const request = (async () => {
      const response = await fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin", cache: "no-store" });
      if (response.status === 401 || response.status === 403) {
        if (expectedGeneration === generation) expire();
        return null;
      }
      if (!response.ok) throw new Error("Couldn’t restore the local session. Check the backend and retry.");
      return accept(await response.json() as Session, expectedGeneration);
    })();
    refreshing = request;
    void request.finally(() => {
      if (refreshing === request) refreshing = null;
    }).catch(() => {});
  }
  return refreshing;
}

export function restoreSession() { return session ? Promise.resolve(session) : refreshSession(); }

export async function login(email: string, password: string): Promise<User> {
  const expectedGeneration = ++generation;
  const response = await fetch("/api/auth/login", {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (response.status === 401 || response.status === 403) throw new Error("That email or password didn’t match.");
  if (response.status === 429) throw new Error("Too many sign-in attempts. Wait before trying again.");
  if (!response.ok) throw new Error("Sign-in is unavailable. Check the backend and retry.");
  const accepted = accept(await response.json() as Session, expectedGeneration);
  if (!accepted) throw new Error("The session changed. Please sign in again.");
  return accepted.user;
}

export async function logout() {
  const response = await fetch("/api/auth/logout", {
    method: "POST",
    headers: session ? { Authorization: `Bearer ${session.accessToken}` } : undefined,
    credentials: "same-origin", cache: "no-store",
  });
  if (!response.ok && response.status !== 401) throw new Error("Couldn’t sign out. Check the backend and retry.");
  expire();
}

export async function sessionFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const send = (token: string) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetch(url, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  };
  const current = session ?? (await refreshSession());
  if (!current) throw new Error("Your session expired. Sign in again.");
  let response = await send(current.accessToken);
  if (response.status === 401) {
    const latest = session && session.accessToken !== current.accessToken ? session : await refreshSession();
    if (!latest) throw new Error("Your session expired. Sign in again.");
    response = await send(latest.accessToken);
    if (response.status === 401) expire();
  }
  return response;
}
