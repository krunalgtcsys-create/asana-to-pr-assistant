export const levels = ["Low", "Medium", "High"] as const;
export type Level = (typeof levels)[number];
export type ScopeOption = { level: Level; includes: string; excludes: string; effort: string; rationale?: string; replyDraft?: string };
export type Scope = {
  requirements: string[];
  questions: string[];
  acceptanceCriteria: string[];
  reply: string;
  options: ScopeOption[];
  selected: Level;
  provenance?: { source: "local-template" | "ollama" | "reviewer-edited"; warning?: string };
};
export type SourceType = "manual" | "document" | "email" | "whatsapp";
export type AttachmentNote = { name: string; status: "reviewed" | "unread"; note: string };
export type TicketInput = { title: string; project: string; description: string; comments: string; sourceType?: SourceType; attachmentNotes?: AttachmentNote[] };
export type Ticket = Omit<TicketInput, "sourceType"> & {
  sourceType?: SourceType | "asana";
  id: string;
  scope: Scope | null;
  revision: number;
  approvedRevision: number | null;
  createdAt: string;
  updatedAt: string;
};
export function phase(ticket: Ticket) {
  if (ticket.approvedRevision === ticket.revision) return "Approved";
  return ticket.scope ? "In review" : "Captured";
}
