import type { Scope, Ticket, TicketInput } from "@/types/ticket";
import { sessionFetch } from "@/lib/auth";

export type TicketPage = { items: Ticket[]; total: number; page: number; pageSize: number };

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await sessionFetch(`/api/tickets${path}`, {
      method, cache: "no-store", headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Couldn’t reach the local API. Check that the backend is running and retry.");
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { message?: string | string[] } | null;
    const message = Array.isArray(payload?.message) ? payload.message.join(" ") : payload?.message;
    throw new ApiError(response.status,
      response.status === 409 ? "This revision has changed. Reopen the ticket to load the latest version before trying again." :
      message || (response.status >= 500 ? "The local API couldn’t complete that action. Try again." : "The request could not be completed."));
  }
  return await response.json() as T;
}
const ticketPath = (id: string) => `/${encodeURIComponent(id)}`;

export const ticketsApi = {
  list: (page: number, pageSize: number, q: string) => request<TicketPage>(
    `?${new URLSearchParams({ page: String(page), pageSize: String(pageSize), q })}`,
  ),
  get: (id: string) => request<Ticket>(ticketPath(id)),
  create: (input: TicketInput) => request<Ticket>("", "POST", input),
  analyze: (id: string, revision: number) => request<Ticket>(`${ticketPath(id)}/analyze`, "POST", { revision }),
  save: (id: string, revision: number, scope: Scope) => request<Ticket>(`${ticketPath(id)}/scope`, "PUT", { revision, scope }),
  approve: (id: string, revision: number) => request<Ticket>(`${ticketPath(id)}/approve`, "POST", { revision }),
  download: async (ticket: Ticket) => {
    const response = await sessionFetch(`/api/tickets${ticketPath(ticket.id)}/export`, { cache: "no-store" });
    if (!response.ok) throw new ApiError(response.status, "The export is not ready. Reload the ticket and check that the scope exists.");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = `scope-${ticket.id}-r${ticket.revision}.md`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
export const sampleTicket: TicketInput = {
  title: "Optional cancellation feedback",
  project: "Sample App",
  description: "Add a single-choice, optional feedback survey when a customer cancels. The original request suggested showing it before cancellation. Include a Skip action and an optional Other detail. Cancellation must work without an answer.",
  comments: "Apr 8 · Client: Show the survey after cancellation is successfully confirmed instead.\nApr 9 · Delivery: Do not assume store-managed cancellation is in this release; confirm whether it belongs in a separate estimate.",
};
