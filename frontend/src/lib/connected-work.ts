import { sessionFetch } from "@/lib/auth";
import type { Ticket } from "@/types/ticket";

export async function connectedRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await sessionFetch(path, init);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string | string[] } | null;
    const detail = Array.isArray(body?.message) ? body.message.join(" ") : body?.message;
    throw new Error(detail ?? (response.status === 404 ? "This workflow is not available on the local API." : "The local API couldn’t complete this action."));
  }
  return await response.json() as T;
}

export function jsonPost(value: unknown): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) };
}
export function asanaLink(url: string) {
  try {
    const value = new URL(url);
    return value.origin === "https://app.asana.com" ? value.href : null;
  } catch { return null; }
}
export type AsanaStatus = { readEnabled: boolean; writeEnabled: boolean; allowedProjects: string[] };
export type AsanaPreview = {
  taskId: string; title: string; description: string; comments: string; project: string;
  projectId: string; sourceUrl: string; previewId: string;
};
export type AsanaAction = { id: string; status: string; text: string; revision: number; createdAt: string };
export type AsanaSource = { taskId: string; sourceUrl: string; actions: AsanaAction[] };

export const asanaApi = {
  status: () => connectedRequest<AsanaStatus>("/api/asana/status"),
  preview: (taskId: string) => connectedRequest<AsanaPreview>("/api/asana/preview", jsonPost({ taskId })),
  import: (preview: AsanaPreview) => connectedRequest<Ticket>("/api/asana/import", jsonPost({ taskId: preview.taskId, previewId: preview.previewId })),
  source: (id: string) => connectedRequest<AsanaSource | null>(`/api/asana/tickets/${encodeURIComponent(id)}`),
  sync: (id: string, revision: number, previewId: string) =>
    connectedRequest<Ticket>(`/api/asana/tickets/${encodeURIComponent(id)}/sync`, jsonPost({ revision, previewId })),
  stage: (id: string, revision: number, text: string) =>
    connectedRequest<AsanaAction>(`/api/asana/tickets/${encodeURIComponent(id)}/comments`, jsonPost({ revision, text })),
  send: (id: string, revision: number) => connectedRequest<AsanaAction>(`/api/asana/comments/${encodeURIComponent(id)}/send`, jsonPost({ revision })),
};
export type Extraction = {
  name: string; text: string; warnings: string[]; pages?: number | unknown[];
  kind?: "document" | "text" | "image" | "audio" | "video";
  needsManualReview?: boolean; durationSeconds?: number;
};
export type ExportFormat = "docx" | "pdf";
export const documentApi = {
  extract: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return connectedRequest<Extraction>("/api/documents/extract", { method: "POST", body });
  },
  download: async (ticket: Ticket, format: ExportFormat) => {
    const response = await sessionFetch(`/api/documents/tickets/${encodeURIComponent(ticket.id)}/export?format=${format}`);
    if (!response.ok) {
      const result = await response.json().catch(() => null) as {message?: string} | null;
      throw new Error(result?.message ?? `Couldn’t create the ${format.toUpperCase()} export.`);
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = `scope-${ticket.id}-r${ticket.revision}.${format}`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};

export type Mapping = { id: string; ticketId: string; kind: "local" | "github"; location: string; checkout: string; ref: string; baseCommit: string; createdAt: string };
export type EstimateAcceptance = { id: string; ticketId: string; revision: number; evidence: string; source: "operator-attested"; createdAt: string };
export type QaCheck = { name: string; status: "passed" | "failed" | "blocked" | "not-run"; evidence: string };
export type DeliveryRun = {
  id: string; ticketId: string; mappingId: string; estimateId: string; revision: number; baseCommit: string;
  patchDigest: string; paths: string[]; status: "awaiting-build-approval" | "candidate-ready" | "failed"; createdAt: string;
  patch?: string; branch?: string; candidateCommit?: string; diff?: string; verification?: string; failure?: string; approvedAt?: string; qa?: { source: "operator-attested"; checks: QaCheck[]; recordedAt: string };
};
export type DeliveryState = { mappings: Mapping[]; estimates: EstimateAcceptance[]; runs: DeliveryRun[]; publishing: { available: boolean; reason?: string; allowedRepositories?: string[] } };

export const deliveryApi = {
  list: (ticketId: string) => connectedRequest<DeliveryState>(`/api/delivery?ticketId=${encodeURIComponent(ticketId)}`),
  map: (value: { ticketId: string; kind: Mapping["kind"]; location: string; checkout?: string; ref: string }) =>
    connectedRequest<Mapping>("/api/delivery/mappings", jsonPost(value)),
  accept: (value: { ticketId: string; revision: number; evidence: string }) =>
    connectedRequest<EstimateAcceptance>("/api/delivery/estimates", jsonPost(value)),
  propose: (value: {ticketId: string; revision: number; mappingId: string; estimateId: string; patch: string}) =>
    connectedRequest<DeliveryRun>("/api/delivery/runs", jsonPost(value)),
  run: (id: string) => connectedRequest<DeliveryRun>(`/api/delivery/runs/${encodeURIComponent(id)}`),
  qa: (run: DeliveryRun, checks: QaCheck[]) => connectedRequest<DeliveryRun>(
    `/api/delivery/runs/${encodeURIComponent(run.id)}/qa`,
    jsonPost({ candidateCommit: run.candidateCommit, checks }),
  ),
  artifact: (run: DeliveryRun, type: "artifact" | "patch") => saveConnectedFile(
    `/api/delivery/runs/${encodeURIComponent(run.id)}/${type}`,
    `delivery-${run.id}.${type === "patch" ? "patch" : "md"}`,
  ),
  build: (run: DeliveryRun) => connectedRequest<DeliveryRun>(
    `/api/delivery/runs/${encodeURIComponent(run.id)}/build`,
    jsonPost({ revision: run.revision, baseCommit: run.baseCommit, patchDigest: run.patchDigest }),
  ),
};

async function saveConnectedFile(path: string, name: string) {
  const response = await sessionFetch(path);
  if (!response.ok) {
    const result = await response.json().catch(() => null) as {message?: string} | null;
    throw new Error(result?.message ?? "Couldn’t download this delivery evidence.");
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url; link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type FeedbackKind = "bug" | "new-scope" | "clarify";
export type Feedback = { id: string; kind: FeedbackKind; text: string; evidence: string; revision: number; createdAt: string };
export type Closeout = { id: string; revision: number; actualMinutes: number; acceptanceEvidence: string; lessons: string; createdAt: string };
const reviewPath = (id: string) => `/api/review/${encodeURIComponent(id)}`;
export const reviewApi = {
  list: (id: string) => connectedRequest<{ feedback: Feedback[]; closeouts: Closeout[] }>(reviewPath(id)),
  feedback: (id: string, value: Omit<Feedback, "id" | "createdAt">) =>
    connectedRequest<Feedback>(`${reviewPath(id)}/feedback`, jsonPost(value)),
  closeout: (id: string, value: Omit<Closeout, "id" | "createdAt">) =>
    connectedRequest<Closeout>(`${reviewPath(id)}/closeout`, jsonPost(value)),
};

export type GitHubPreview = { url: string; branch: string; baseCommit: string; private: boolean };
export const githubApi = {
  status: () => connectedRequest<{ enabled: boolean }>("/api/github/status"),
  preview: (url: string, branch: string) => connectedRequest<GitHubPreview>("/api/github/preview", jsonPost({ url, branch })),
};

export type CodingProposal = {
  id: string; revision: number; baseCommit: string; model: string; paths: string[]; status: string;
};
export const codingApi = {
  status: () => connectedRequest<{ enabled: boolean; model?: string }>("/api/coding/status"),
  propose: (value: { ticketId: string; revision: number; mappingId: string; estimateId: string; paths: string[] }) =>
    connectedRequest<CodingProposal>("/api/coding/proposals", jsonPost(value)),
  generate: (value: CodingProposal) => connectedRequest<{ status: string; patch?: string; error?: string }>(
    `/api/coding/proposals/${encodeURIComponent(value.id)}/generate`,
    jsonPost({ revision: value.revision, baseCommit: value.baseCommit }),
  ),
};

export type Publication = {
  id: string; runId: string; revision: number; repository: string; branch: string; baseBranch: string; baseCommit: string; candidateCommit: string;
  title: string; body: string; approvalDigest: string; status: "awaiting-publication-approval" | "blocked" | "uncertain" | "published";
  detail?: string; branchSha?: string; pullNumber?: number; pullUrl?: string; createdAt: string;
};
type PublicationInput = Pick<Publication, "revision" | "candidateCommit" | "repository" | "branch" | "baseBranch" | "title" | "body">;
const publicationsPath = (runId: string) => `/api/delivery/runs/${encodeURIComponent(runId)}/publications`;
export const publicationApi = {
  list: (runId: string) => connectedRequest<Publication[]>(publicationsPath(runId)),
  preview: (runId: string, input: PublicationInput) => connectedRequest<Publication>(publicationsPath(runId), jsonPost(input)),
  publish: (entry: Publication) => connectedRequest<Publication>(`${publicationsPath(entry.runId)}/${encodeURIComponent(entry.id)}/publish`, jsonPost({ approvalDigest: entry.approvalDigest })),
};

export type VerificationProfile = { id: string; executable: string; args: string[]; timeoutMs: number };
export type VerificationPlan = VerificationProfile & {
  runId: string; candidateCommit: string; profileId: string; revision: number;
  status: "awaiting-approval" | "running" | "passed" | "failed" | "timed-out" | "blocked";
  exitCode?: number | null; output?: string; result?: {exitCode?: number | null; output?: string};
};
export const verificationApi = {
  profiles: (run: DeliveryRun) => connectedRequest<{ available: boolean; profiles: VerificationProfile[]; reason?: string }>(
    `/api/verification/profiles?${new URLSearchParams({ runId: run.id, candidateCommit: run.candidateCommit ?? "" })}`,
  ),
  plan: (run: DeliveryRun, profileId: string) => connectedRequest<VerificationPlan>("/api/verification/plan",
    jsonPost({ runId: run.id, candidateCommit: run.candidateCommit, profileId }),
  ),
  run: (id: string) => connectedRequest<VerificationPlan>(`/api/verification/plans/${encodeURIComponent(id)}/run`, jsonPost({ confirm: true })),
  read: (id: string) => connectedRequest<VerificationPlan>(`/api/verification/plans/${encodeURIComponent(id)}`),
};
