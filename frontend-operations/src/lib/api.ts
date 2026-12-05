/**
 * NEXUS AI API client — Spring Boot serving platform, contract verified at baseline 7dc4649.
 * Base URL comes from VITE_API_BASE_URL; when unset no request is made and no URL is assumed.
 * TEXT, CODE and IMAGE share the inference endpoint.
 */
import { z } from "zod";

const configuredBase = import.meta.env["VITE_API_BASE_URL"] as string | undefined;
export const API_BASE_URL = configuredBase === "/" ? "/" : configuredBase?.replace(/\/$/, "") || undefined;
const apiUrl = (base: string, path: string) => (base === "/" ? "" : base) + path;

export const isApiConfigured = () => Boolean(API_BASE_URL);

export const ENDPOINTS = { health: "/api/health", inference: "/api/inference" } as const;

export class ApiError extends Error {
  constructor(
    message: string,
    public status?: number,
    public requestId?: string,
    public routing?: RoutingEvidence,
  ) {
    super(message);
  }
}

export type Capability = "AUTO" | "TEXT" | "CODE" | "IMAGE" | "HEALTHCARE";
export const workspaceRegistrationSchema = z.object({
  username: z.string().min(3, "Username must be 3–64 characters.").max(64, "Username must be 3–64 characters.").regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Username must start with a letter or digit and contain only letters, digits, dots, dashes, or underscores."),
  password: z.string().min(12, "Password must be 12–256 characters.").max(256, "Password must be 12–256 characters."),
});
export const workspaceLoginSchema = z.object({
  username: z.string().min(1, "Enter your username.").max(64, "Username must be at most 64 characters."),
  password: z.string().min(1, "Enter your password.").max(256, "Password must be at most 256 characters."),
});
export type WorkspaceCredentials = z.infer<typeof workspaceRegistrationSchema>;
export interface WorkspaceUser { username: string }
const workspaceUserSchema = z.object({ username: z.string().min(1).max(64) });
const WORKSPACE_ACCOUNT = "/api/workspace/account";

async function workspaceRequest(path: string, method: "GET" | "POST", expectedStatus: number, credentials?: WorkspaceCredentials, base = API_BASE_URL): Promise<WorkspaceUser | null> {
  if (!base) throw new ApiError("API not configured — set VITE_API_BASE_URL");
  const response = await fetch(apiUrl(base, WORKSPACE_ACCOUNT + path), {
    method,
    credentials: "include",
    headers: { Accept: "application/json", "X-Nexus-Workspace": "1", ...(credentials ? { "Content-Type": "application/json" } : {}) },
    ...(credentials ? { body: JSON.stringify(credentials) } : {}),
  });
  if (method === "GET" && response.status === 401) return null;
  const text = await response.text();
  if (!response.ok) throw errorFromBody(response.status, response.statusText, text);
  if (response.status !== expectedStatus) throw new ApiError(`Unexpected account response status: ${response.status}`, response.status);
  if (expectedStatus === 204) return null;
  try {
    return workspaceUserSchema.parse(JSON.parse(text));
  } catch {
    throw new ApiError("Malformed account response — missing or invalid username");
  }
}

export async function registerWorkspaceAccount(credentials: WorkspaceCredentials, base?: string): Promise<WorkspaceUser> {
  const user = await workspaceRequest("/register", "POST", 201, workspaceRegistrationSchema.parse(credentials), base);
  if (!user) throw new ApiError("Account response did not include a user");
  return user;
}
export async function loginWorkspaceAccount(credentials: WorkspaceCredentials, base?: string): Promise<WorkspaceUser> {
  const user = await workspaceRequest("/login", "POST", 200, workspaceLoginSchema.parse(credentials), base);
  if (!user) throw new ApiError("Account response did not include a user");
  return user;
}
export const getWorkspaceAccount = (base?: string): Promise<WorkspaceUser | null> => workspaceRequest("", "GET", 200, undefined, base);
export async function logoutWorkspaceAccount(base?: string): Promise<void> {
  await workspaceRequest("/logout", "POST", 204, undefined, base);
}
export type Task = "sentiment-analysis" | "code-language" | "image-classification" | "chest-xray";
export interface WorkerView { endpoint: string; reachable: boolean; healthy: boolean; reportedCapability: string | null; model: string | null; revision: string | null; inFlight?: number }
export interface Pool { capability: string; policy: string; workerCount: number; healthyCount: number; workers: WorkerView[] }
export interface Capabilities { defaultCapability: string; capabilities: Pool[]; failoverEnabled?: boolean; budgetMs?: number }
export interface Attempt { endpoint: string; outcome: string; elapsedMs: number; failureClass: string | null }
export interface TrackedRequest { requestId: string; status: string; capability: string; workerEndpoint: string | null; totalMs: number | null; receivedAt: string; errorCode: string | null; routing?: RoutingEvidence | null }
export interface RoutingEvidence {
  policy: string;
  chosen: string;
  reason: string;
  attempts?: Attempt[];
  poolSize?: number;
  eligibleCount?: number;
  candidates?: { endpoint: string; eligible: boolean; note: string; inFlight: number | null }[];
  terminalReason?: string;
}
export interface InferenceResult {
  prediction: { label: string; score: number };
  worker: string;
  workerEndpoint: string;
  model: string;
  version: string;
  totalLatencyMs: number;
  requestId: string;
  capability?: string;
  task?: string;
  researchOnly?: boolean;
  scoreMeaning?: string;
  topK?: { label: string; score: number }[];
  routing?: RoutingEvidence;
}

/** Extract the server's error/message from a failed response body (JSON or text). */
export function errorFromBody(status: number, statusText: string, body: string): ApiError {
  let msg = body.trim();
  let requestId: string | undefined;
  let routing: RoutingEvidence | undefined;
  try {
    const j = JSON.parse(body) as { error?: unknown; message?: unknown; requestId?: string; routing?: RoutingEvidence };
    requestId = j.requestId;
    routing = j.routing;
    const parts = [j.error, j.message].filter(
      (x): x is string => typeof x === "string" && x.length > 0,
    );
    if (parts.length) msg = parts.join(": ");
  } catch {
    /* plain text body */
  }
  return new ApiError(
    `${status}${statusText ? " " + statusText : ""}${msg ? " — " + msg : ""}`,
    status,
    requestId,
    routing,
  );
}

async function send(path: string, init?: RequestInit, base = API_BASE_URL): Promise<string> {
  if (!base) throw new ApiError("API not configured — set VITE_API_BASE_URL");
  const res = await fetch(apiUrl(base, path), { ...init, signal: init?.signal ?? AbortSignal.timeout(path === ENDPOINTS.inference ? 60000 : 15000) });
  const text = await res.text();
  if (!res.ok) throw errorFromBody(res.status, res.statusText, text);
  return text;
}

export function parseInference(text: string): InferenceResult {
  const r = JSON.parse(text) as InferenceResult;
  if (!r || typeof r.prediction?.label !== "string" || typeof r.prediction?.score !== "number")
    throw new ApiError("Malformed inference response — missing prediction.label/score");
  return r;
}

export const api = {
  capabilities: async (base?: string): Promise<Capabilities> => {
    const value = JSON.parse(await send("/api/capabilities", undefined, base ?? API_BASE_URL));
    if (!Array.isArray(value?.capabilities) || value.capabilities.some((p: Pool) =>
      typeof p.capability !== "string" || typeof p.policy !== "string" || !Number.isInteger(p.workerCount) || !Number.isInteger(p.healthyCount) || !Array.isArray(p.workers) ||
      p.workers.some(w => typeof w.endpoint !== "string" || typeof w.reachable !== "boolean" || typeof w.healthy !== "boolean")))
      throw new ApiError("Malformed worker health response");
    return value;
  },
  requests: async (base?: string): Promise<TrackedRequest[]> => {
    const value = JSON.parse(await send("/api/requests?limit=100", undefined, base ?? API_BASE_URL));
    if (!Array.isArray(value) || value.some(r => typeof r.requestId !== "string" || typeof r.status !== "string")) throw new ApiError("Malformed request history response");
    return value;
  },
  /** Plain-text health; connected = any 2xx status. Returns the raw body. */
  health: (base?: string) =>
    send(ENDPOINTS.health, { headers: { Accept: "text/plain, */*" } }, base ?? API_BASE_URL),
  inference: async (input: string, base?: string, capability: Capability = "TEXT", task?: Task) =>
    parseInference(
      await send(
        ENDPOINTS.inference,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ capability, input, ...(task ? { task } : {}) }),
        },
        base ?? API_BASE_URL,
      ),
    ),
};


/**
 * My Tasks client for the saved-task API under /api/workspace/tasks (PR #20).
 * Account calls (sign-in, sign-out) are the workspace*Account functions above.
 * Calls send the session cookie (credentials: "include") and every POST carries
 * X-Nexus-Workspace: 1, which the backend requires.
 */

export type TaskState = "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
export interface TaskSummary { sequence: number; id: string; title: string; state: TaskState; createdMs: number; updatedMs: number }
export interface TaskUpdate { id: string; question: string; answer: string; createdMs: number }
export interface TaskDetail {
  summary: TaskSummary;
  capability: string;
  task: string | null;
  input: string;
  result: InferenceResult | null;
  error: string | null;
  updates: TaskUpdate[];
}

export const PAGE_SIZE = 50;
export const ACTIVE_STATES: readonly TaskState[] = ["QUEUED", "RUNNING"];
export const isActive = (state: TaskState) => ACTIVE_STATES.includes(state);

export class WorkspaceError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

/** A v4 UUID. crypto.randomUUID only exists in secure contexts, and a phone on plain HTTP is not one. */
export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const FRIENDLY: Record<number, string> = {
  401: "Sign in to your workspace.",
  403: "The request was refused. Reload the page and try again.",
  404: "Task not found.",
  409: "This ID was already used with different content.",
  429: "You have too many active tasks. Wait for one to finish.",
};

async function call<T>(path: string, init?: RequestInit, base = API_BASE_URL): Promise<T> {
  if (!base) throw new WorkspaceError("API not configured — set VITE_API_BASE_URL");
  const post = init?.method === "POST";
  let res: Response;
  try {
    res = await fetch(apiUrl(base, "/api/workspace" + path), {
      ...init,
      credentials: "include",
      headers: { Accept: "application/json", ...(post ? { "Content-Type": "application/json", "X-Nexus-Workspace": "1" } : {}), ...init?.headers },
      signal: init?.signal ?? AbortSignal.timeout(15000),
    });
  } catch {
    throw new WorkspaceError("Could not reach the server. Check your connection and try again.");
  }
  const text = await res.text();
  if (!res.ok) {
    let message = "";
    try { const m = (JSON.parse(text) as { message?: unknown }).message; if (typeof m === "string") message = m; } catch { /* not JSON */ }
    throw new WorkspaceError(message || FRIENDLY[res.status] || `Request failed (${res.status}).`, res.status);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

const body = (value: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(value) });

function isSummary(s: unknown): s is TaskSummary {
  const t = s as TaskSummary;
  return !!t && typeof t.id === "string" && typeof t.sequence === "number" && typeof t.state === "string";
}

export const workspace = {
  /** Same id + same payload returns the existing task, so a retry after a dropped connection is safe. */
  submit: async (submission: { id: string; capability: Capability; input: string; task?: Task }) => {
    const s = await call<TaskSummary>("/tasks", body(submission));
    if (!isSummary(s)) throw new WorkspaceError("Malformed task response");
    return s;
  },
  list: async (before?: number) => {
    const list = await call<TaskSummary[]>(`/tasks${before === undefined ? "" : `?before=${before}`}`);
    if (!Array.isArray(list) || !list.every(isSummary)) throw new WorkspaceError("Malformed task list");
    return list;
  },
  detail: async (id: string) => {
    const d = await call<TaskDetail>(`/tasks/${encodeURIComponent(id)}`);
    if (!d || !isSummary(d.summary) || !Array.isArray(d.updates)) throw new WorkspaceError("Malformed task detail");
    return d;
  },
  ask: (taskId: string, question: { id: string; question: string }) =>
    call<TaskUpdate>(`/tasks/${encodeURIComponent(taskId)}/updates`, body(question)),
};
