import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ENDPOINTS, isApiConfigured, type Capability, type Task, type InferenceResult, type Capabilities, type TrackedRequest, type RoutingEvidence, type WorkerView, ApiError,
  workspace, newId, isActive, PAGE_SIZE, WorkspaceError, getWorkspaceAccount, logoutWorkspaceAccount, type TaskDetail, type TaskSummary, type TaskState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Metric, Panel, Status, Tabs } from "./ui";
import { WorkspaceAccount } from "./WorkspaceAccount";

export function workerState(w: WorkerView, capability: string) {
  if (!w.reachable) return "Unreachable";
  if (!w.healthy) return "Unhealthy";
  if (w.reportedCapability !== capability) return "Capability mismatch";
  return "Healthy";
}
export function failoverState(routing?: RoutingEvidence | null) {
  const attempts = routing?.attempts;
  if (!Array.isArray(attempts)) return "Attempt evidence unavailable";
  if (attempts.length < 2) return "No retry recorded";
  if (new Set(attempts.map(a => a.endpoint)).size < 2) return "No alternate worker recorded";
  return attempts.at(-1)?.outcome === "SUCCEEDED" ? "Recovered on another worker" : "Alternate worker attempted";
}
function useLive<T>(fetcher: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState("");
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (!isApiConfigured()) throw new Error("API not configured");
        const result = await fetcher();
        if (active) { setData(result); setError(""); setChecked(new Date().toLocaleTimeString()); }
      } catch (e) {
        if (active) { setData(null); setError((e as Error).message); setChecked(""); }
      } finally { if (active) timer = setTimeout(refresh, 5000); }
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [fetcher]);
  return { data, error, checked };
}
const getCapabilities = () => api.capabilities();
const getRequests = () => api.requests();
function Availability({ error, checked }: { error: string; checked: string }) {
  return <p className="mb-4 text-xs text-muted-foreground" role="status">
    {error ? "Unavailable — " + error : checked ? "Last completed check " + checked + " · refreshes every 5 seconds" : "Checking…"}
  </p>;
}
export function RoutingDetails({ routing }: { routing: RoutingEvidence }) {
  return <div className="space-y-2 border-t hairline pt-3 text-xs">
    <p>Policy: {routing.policy ?? "Unavailable"} · eligible: {routing.eligibleCount ?? "—"} / {routing.poolSize ?? "—"}</p>
    <p>{routing.reason}</p><p>Selected endpoint: {routing.chosen ?? "None"}</p>
    <p>{failoverState(routing)}</p>
    {routing.attempts?.map((a, i) => <div key={i} className="rounded border hairline p-2">
      Attempt {i + 1}: {a.endpoint} → {a.outcome} · {a.elapsedMs} ms {a.failureClass && <span> · {a.failureClass}</span>}
    </div>)}
    {routing.terminalReason && <p>Final reason: {routing.terminalReason}</p>}
    {!!routing.candidates?.length && <details><summary>Workers considered at dispatch</summary>
      {routing.candidates.map(c => <p key={c.endpoint}>{c.endpoint} · {c.note} · in-flight at selection: {c.inFlight ?? "Unavailable"}</p>)}
    </details>}
  </div>;
}
const HOME_TABS = ["My deployments", "Overview", "Workers"] as const;
export function HomeScreen() {
  const [tab, setTab] = useState<(typeof HOME_TABS)[number]>("My deployments");
  return <div><Tabs value={tab} options={HOME_TABS} onChange={setTab} />
    <div className="space-y-4 pt-6">{tab === "Workers" ? <WorkersTable /> : <><OperationsSummary /><WorkersTable />{tab === "Overview" && <RequestEvidence />}</>}</div>
  </div>;
}
function OperationsSummary() {
  const live = useLive<Capabilities>(getCapabilities);
  const pools = live.data?.capabilities;
  const configured = pools?.reduce((n, p) => n + p.workerCount, 0);
  const healthy = pools?.reduce((n, p) => n + p.healthyCount, 0);
  const models = pools ? new Set(pools.flatMap(p => p.workers.filter(w => workerState(w, p.capability) === "Healthy" && w.model && w.revision).map(w => w.model + "@" + w.revision))).size : null;
  return <Panel title="Live operations"><Availability {...live} />
    <div className="grid gap-6 md:grid-cols-3">
      <Metric label="Configured pool entries" value={configured ?? "—"} note="A URL can appear in more than one pool" />
      <Metric label="Healthy matching entries" value={healthy ?? "—"} note="Reachable, healthy and correct capability" />
      <Metric label="Observed model revisions" value={models ?? "—"} note="From healthy matching workers" />
    </div>
    <div className="mt-5 grid gap-4 md:grid-cols-3 text-sm">
      <p>Load balancing: {pools?.map(p => p.capability + ": " + p.policy).join(" · ") || "Status unavailable"}</p>
      <p>Failover: {live.data?.failoverEnabled == null ? "Status unavailable" : live.data.failoverEnabled ? "Enabled" : "Disabled"}{live.data?.budgetMs != null && ` · dispatch budget ${live.data.budgetMs} ms`}. Actual attempts appear below.</p>
      <p>Autoscaling: Planned. CPU, memory and global throughput: unavailable.</p>
    </div>
  </Panel>;
}
export function WorkersTable() {
  const live = useLive<Capabilities>(getCapabilities);
  return <Panel title="Worker health and deployed models"><Availability {...live} />
    <p className="mb-3 text-xs text-muted-foreground">In-flight is this backend's reservation snapshot before its health probes, not cluster-wide load or a worker queue.</p>
    {live.data?.capabilities.length === 0 && <p>No worker pools configured.</p>}
    <div className="overflow-x-auto"><table className="w-full min-w-[700px] text-left text-sm">
      <thead><tr>{["Pool / policy", "Endpoint", "State", "Reported capability", "In-flight", "Model / revision"].map(h => <th className="pb-3 font-normal" key={h}>{h}</th>)}</tr></thead>
      <tbody>{live.data?.capabilities.flatMap(p => p.workers.map(w => <tr className="border-t hairline" key={p.capability + w.endpoint}>
        <td className="py-3">{p.capability}<div className="text-xs text-muted-foreground">{p.policy} · {p.healthyCount}/{p.workerCount} healthy</div></td>
        <td className="font-mono text-xs">{w.endpoint}</td>
        <td><Status tone={workerState(w, p.capability) === "Healthy" ? "ok" : "off"}>{workerState(w, p.capability)}</Status></td>
        <td>{w.reportedCapability ?? "Unknown"}</td><td>{w.inFlight ?? "Unavailable"}</td>
        <td className="max-w-xs break-all font-mono text-xs">{w.model ?? "Unavailable"}<div className="text-muted-foreground">{w.revision ?? "Revision unavailable"}</div></td>
      </tr>))}</tbody>
    </table></div>
  </Panel>;
}
export function ModelsScreen() {
  return <div className="space-y-4"><WorkersTable /><Panel title="Healthcare · chest X-ray">
    <p className="text-sm">Choose Healthcare in Inference, or Auto with the chest X-ray task. A dedicated HEALTHCARE worker is required. Research model scores are not a clinical diagnosis. General image classification is a separate task.</p>
  </Panel></div>;
}
function RequestEvidence() {
  const live = useLive<TrackedRequest[]>(getRequests);
  const rows = live.data;
  const counts = new Map<string, number>();
  rows?.forEach(r => { if (r.workerEndpoint) counts.set(r.workerEndpoint, (counts.get(r.workerEndpoint) ?? 0) + 1); });
  return <Panel title="Recorded requests and failover evidence"><Availability {...live} />
    <p className="mb-4 text-xs text-muted-foreground">Latest {rows?.length ?? "—"} stored requests (limit 100). Best-effort tracking can miss requests; these are sample counts, not global throughput. Endpoint totals use the recorded final endpoint, not every attempt.</p>
    {!!counts.size && <div className="mb-4 flex flex-wrap gap-4">{Array.from(counts).map(([endpoint, n]) => <p className="text-sm" key={endpoint}>{endpoint}: {n} recorded requests</p>)}</div>}
    {rows?.length === 0 && <p>No recorded requests yet.</p>}
    <div className="space-y-3">{rows?.map(r => <details className="rounded border hairline p-3 text-sm" key={r.requestId}>
      <summary className="cursor-pointer break-all">{r.status} · {r.capability} · {r.workerEndpoint ?? "No endpoint"} · {failoverState(r.routing)}</summary>
      <p className="mt-2 text-xs">{r.requestId} · {r.receivedAt} · {r.totalMs ?? "—"} ms {r.errorCode ? "· " + r.errorCode : ""}</p>
      {r.routing ? <RoutingDetails routing={r.routing} /> : <p className="mt-2">Routing evidence unavailable.</p>}
    </details>)}</div>
  </Panel>;
}
export function RoutingScreen() { return <div className="space-y-4"><OperationsSummary /><RequestEvidence /></div>; }
export function MonitoringScreen() { return <div className="space-y-4"><OperationsSummary /><WorkersTable /><RequestEvidence /></div>; }

export function useHealth() {
  const [state, setState] = useState<"unset" | "checking" | "ok" | "down">(isApiConfigured() ? "checking" : "unset");
  const [detail, setDetail] = useState<string>("");
  const check = async () => {
    if (!isApiConfigured()) return;
    setState("checking");
    try { setDetail((await api.health()).slice(0, 80)); setState("ok"); } catch (e) { setDetail((e as Error).message); setState("down"); }
  };
  useEffect(() => { void check(); }, []);
  return { state, detail, check };
}

const CAPS = [
  { id: "AUTO", label: "Auto", on: true },
  { id: "HEALTHCARE", label: "Healthcare", on: true },
  { id: "TEXT", label: "Text", on: true },
  { id: "CODE", label: "Code language", on: true },
  { id: "IMAGE", label: "Image", on: true },
] as const;

export function HealthcareNotice({ result }: { result: Pick<InferenceResult, "capability" | "task" | "researchOnly" | "scoreMeaning"> }) {
  if (result.capability !== "HEALTHCARE" && result.task !== "chest-xray" && result.researchOnly !== true) return null;
  return <div className="rounded border hairline p-3 text-sm" role="note">
    <strong>Research only — not a diagnosis.</strong>
    <p>{result.scoreMeaning || "Independent model scores, not calibrated disease probabilities or diagnoses."}</p>
    <p>This result does not establish or exclude disease. The model does not verify that an uploaded image is a chest X-ray.</p>
  </div>;
}

export function InferenceScreen() {
  const health = useHealth();
  const [capability, setCapability] = useState<Capability>("AUTO");
  const [text, setText] = useState("The new routing layer made our latency drop dramatically.");
  const [task, setTask] = useState<Task | "">("");
  const [uploading, setUploading] = useState(false);
  const medical = capability === "HEALTHCARE" || (capability === "AUTO" && task === "chest-xray");
  const [res, setRes] = useState<InferenceResult | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setErr(null); setRes(null); setFailure(null);
    try { setRes(await api.inference(text, undefined, capability, capability === "AUTO" ? (task || undefined) : medical ? "chest-xray" : undefined)); } catch (e) { setErr((e as Error).message); if (e instanceof ApiError) setFailure(e); } finally { setBusy(false); }
  };
  const rt = res?.routing;
  const upload = async (file?: File) => {
    if (!file) return;
    setErr(null); setRes(null); setFailure(null); setText(""); setUploading(true);
    try {
      if (!["image/png", "image/jpeg"].includes(file.type)) throw new Error("Choose a PNG or JPEG image.");
      if (file.size > 5_000_000) throw new Error("Image must be no larger than 5 MB.");
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Image could not be read."));
        reader.readAsDataURL(file);
      });
      setText(data);
    } catch (e) { setErr((e as Error).message); }
    finally { setUploading(false); }
  };
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
      <Panel title={`Inference · ${capability}`} right={<span className="micro">POST {ENDPOINTS.inference}</span>}>
        <div className="mb-3 flex flex-wrap gap-2">
          {CAPS.map((c) => (
            <button key={c.id} type="button" disabled={busy || uploading} aria-pressed={capability === c.id}
              onClick={() => { setCapability(c.id); setText(""); setRes(null); setErr(null); setFailure(null); }}
              className={cn("rounded-[3px] border px-2 py-0.5 text-[12px]", capability === c.id ? "border-leaf/60 text-leaf" : "hairline text-muted-foreground")}>{c.label}</button>
          ))}
        </div>
        {capability === "AUTO" && <label className="mb-4 block text-sm">Task
          <select aria-label="Auto task" value={task} disabled={busy || uploading} onChange={e => { setTask(e.target.value as Task | ""); setRes(null); setErr(null); setFailure(null); }} className="ml-3 rounded border hairline bg-background p-2">
            <option value="">Detect text, code or image</option>
            <option value="sentiment-analysis">Text sentiment</option>
            <option value="code-language">Code language</option>
            <option value="image-classification">General image classification</option>
            <option value="chest-xray">Healthcare · chest X-ray</option>
          </select>
        </label>}
        {medical && <p className="mb-4 text-sm text-muted-foreground">Research demonstration only, not a diagnosis. Upload a frontal chest X-ray PNG or JPEG without personal identifiers. Model scores are not calibrated probabilities of disease; a clinician must interpret medical images.</p>}
        {["AUTO", "IMAGE", "HEALTHCARE"].includes(capability) && <label className="mb-4 block text-sm">
          {medical ? "Upload chest X-ray" : "Upload image"} (PNG/JPEG, up to 5 MB)
          <input className="mt-2 block w-full" aria-label="Upload image" type="file" accept="image/png,image/jpeg" disabled={busy || uploading}
            onChange={e => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
        </label>}
        <textarea
          aria-label={medical || capability === "IMAGE" ? "PNG or JPEG data URL or base64" : capability === "CODE" ? "Code snippet" : capability === "AUTO" ? "Input for automatic routing" : "Text for sentiment analysis"}
          placeholder={medical || capability === "IMAGE" ? "Upload an image or paste a PNG/JPEG data URL" : capability === "CODE" ? "Paste a code snippet" : capability === "AUTO" ? "Enter text, code or upload an image; select a task if ambiguous" : "Enter text for sentiment analysis"}
          disabled={busy || uploading}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          className="w-full resize-none rounded-[4px] border hairline bg-transparent p-3 text-[14px] outline-none focus:border-foreground/30"
        />
        <div className="mt-3 flex items-center justify-between gap-3">
          <Status tone={health.state === "ok" ? "ok" : health.state === "unset" ? "off" : "idle"}>
            {health.state === "ok" ? "Connected" : health.state === "checking" ? "Checking…" : health.state === "down" ? "Unreachable" : "Not connected"}
          </Status>
          <button onClick={run} disabled={busy || uploading || !text.trim() || !isApiConfigured()} className="rounded-[3px] border border-leaf/60 px-4 py-1.5 text-[13px] text-leaf transition-colors hover:bg-leaf hover:text-primary-foreground disabled:opacity-40">
            {busy ? "Running…" : "Run inference"}
          </button>
        </div>
        {!isApiConfigured() && <p className="mt-3 text-[12px] text-muted-foreground">Not connected — set VITE_API_BASE_URL to send real requests.</p>}
        {health.state === "down" && <p className="mt-3 font-mono text-[11px] text-destructive">{health.detail}</p>}
      </Panel>
      <Panel title="Response">
        {res ? (
          <div className="space-y-4">
            <HealthcareNotice result={res} />
            <div>
              <div className="num text-4xl">{res.prediction.label}</div>
              <div className="micro mt-2">score {res.prediction.score.toFixed(3)} · {res.totalLatencyMs}ms</div>
            </div>
            <dl className="grid grid-cols-[90px_1fr] gap-y-1 font-mono text-[11px]">
              {([["model", `${res.model} ${res.version}`], ["worker", res.worker], ["endpoint", res.workerEndpoint], ["request", res.requestId]] as const).map(([k, v]) => (
                <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="break-all">{v}</dd></div>
              ))}
            </dl>
            {res.capability && <p className="text-sm">Resolved capability: {res.capability}</p>}
            {res.topK && <ul className="text-sm">{res.topK.map(p => <li key={p.label}>{p.label}: {p.score.toFixed(3)}</li>)}</ul>}
            {rt && <RoutingDetails routing={rt} />}

          </div>
        ) : err ? (
          <div><p className="font-mono text-[12px] text-destructive">{err}</p>{failure?.requestId && <p className="mt-2 text-xs">Request: {failure.requestId}</p>}{failure?.routing && <RoutingDetails routing={failure.routing} />}</div>
        ) : (
          <p className="text-[12px] text-muted-foreground">No request yet.</p>
        )}
      </Panel>
    </div>
  );
}


/* ---------- My Tasks: saved tasks that survive closing the browser (/api/workspace) ---------- */

const POLL_MS = 4000;
const STATE_LABEL: Record<TaskState, string> = { QUEUED: "Queued", RUNNING: "Running", SUCCEEDED: "Done", FAILED: "Failed" };
const STATE_TONE: Record<TaskState, "ok" | "idle" | "off"> = { QUEUED: "idle", RUNNING: "idle", SUCCEEDED: "ok", FAILED: "off" };
const when = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const STATUS_QUESTIONS = ["What's the status of this task?", "Is my result ready?"];

/** Run fn now and every POLL_MS while active and the page is visible; rerun when the page becomes visible again. */
function usePoll(fn: () => void, active: boolean) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    const tick = () => { if (document.visibilityState === "visible") ref.current(); };
    const id = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, [active]);
}

function readImage(file: File): Promise<string> {
  if (!["image/png", "image/jpeg"].includes(file.type)) return Promise.reject(new Error("Choose a PNG or JPEG image."));
  if (file.size > 5_000_000) return Promise.reject(new Error("Image must be no larger than 5 MB."));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Image could not be read."));
    reader.readAsDataURL(file);
  });
}

function TaskBadge({ state }: { state: TaskState }) {
  return <Status tone={STATE_TONE[state]}>{STATE_LABEL[state] ?? state}</Status>;
}

export function WorkspaceScreen({ selected, onSelect }: { selected?: string | undefined; onSelect: (id?: string) => void }) {
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const session = useRef(0);
  const signedOut = useCallback((generation: number) => {
    if (generation !== session.current) return;
    session.current++;
    setAccount(null);
    setTasks([]);
    setHasMore(false);
    setListError(null);
    setSignOutError(null);
    setSigningOut(false);
  }, []);
  const handle = useCallback((e: unknown, set: (m: string) => void) => {
    if (e instanceof WorkspaceError && e.status === 401) signedOut(session.current); else set((e as Error).message);
  }, [signedOut]);

  useEffect(() => {
    if (!isApiConfigured()) { setError("Not connected — set VITE_API_BASE_URL to use My Tasks."); return; }
    getWorkspaceAccount().then(user => setAccount(user?.username ?? null), (e) => handle(e, setError));
  }, [handle]);

  /** Refresh the newest page and keep any older pages already loaded. */
  const refresh = useCallback(async () => {
    const generation = session.current;
    try {
      const page = await workspace.list();
      if (generation !== session.current) return;
      setListError(null);
      setTasks(old => {
        const fresh = new Map(page.map(t => [t.id, t]));
        const oldest = page.at(-1)?.sequence ?? Infinity;
        return [...page, ...old.filter(t => !fresh.has(t.id) && t.sequence < oldest)];
      });
      setHasMore(h => h || page.length === PAGE_SIZE);
    } catch (e) { if (generation === session.current) handle(e, setListError); }
  }, [handle]);
  const loadOlder = async () => {
    const generation = session.current;
    const last = tasks.at(-1);
    if (!last) return;
    try {
      const page = await workspace.list(last.sequence);
      if (generation !== session.current) return;
      setTasks(old => [...old, ...page.filter(t => !old.some(o => o.id === t.id))]);
      setHasMore(page.length === PAGE_SIZE);
    } catch (e) { if (generation === session.current) handle(e, setListError); }
  };
  useEffect(() => { if (account) void refresh(); }, [account, refresh]);
  usePoll(() => void refresh(), !!account && tasks.some(t => isActive(t.state)));
  const generation = session.current;
  const unauthorized = useCallback(() => signedOut(generation), [generation, signedOut]);
  const upsert = useCallback((s: TaskSummary) => {
    if (generation === session.current)
      setTasks(old => [s, ...old.filter(t => t.id !== s.id)].sort((a, b) => b.sequence - a.sequence));
  }, [generation]);
  async function signOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await logoutWorkspaceAccount();
      if (generation === session.current) {
        onSelect(undefined);
        signedOut(generation);
      }
    } catch (cause) {
      if (generation === session.current) setSignOutError((cause as Error).message);
    } finally {
      if (generation === session.current) setSigningOut(false);
    }
  }

  if (error) return <Panel><p className="text-sm text-destructive">{error}</p></Panel>;
  if (account === undefined) return <Panel><p className="text-sm text-muted-foreground">Checking your workspace…</p></Panel>;
  if (account === null) return <div className="flex justify-center"><WorkspaceAccount onAuthenticated={setAccount} /></div>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">Signed in as <strong className="text-foreground">{account}</strong>. Tasks keep running after you close this page.</span>
        <button type="button" className="text-[12px] underline text-muted-foreground"
          onClick={() => void signOut()} disabled={signingOut}>Sign out</button>
      </div>
      {signOutError && <p role="alert" className="text-sm text-destructive">{signOutError}</p>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="space-y-4">
          <NewTask key={generation} onCreated={(s) => { if (generation === session.current) { upsert(s); onSelect(s.id); } }} onUnauthorized={unauthorized} />
          <Panel title={`My tasks · ${tasks.length}${hasMore ? "+" : ""}`} right={<button type="button" className="micro underline" onClick={() => void refresh()}>Refresh</button>}>
            {listError && <p role="alert" className="mb-2 text-sm text-destructive">{listError}</p>}
            {tasks.length === 0 ? <p className="text-sm text-muted-foreground">No saved tasks yet.</p> : (
              <ul className="divide-y hairline" aria-label="My tasks">
                {tasks.map(t => (
                  <li key={t.id}>
                    <button type="button" onClick={() => onSelect(t.id)} aria-current={t.id === selected ? "true" : undefined}
                      className={cn("flex w-full items-start justify-between gap-3 py-2 text-left", t.id === selected && "text-leaf")}>
                      <span className="min-w-0"><span className="block truncate text-sm">{t.title}</span><span className="micro">{when(t.createdMs)}</span></span>
                      <TaskBadge state={t.state} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {hasMore && <button type="button" className="mt-3 text-[12px] underline" onClick={() => void loadOlder()}>Load older tasks</button>}
          </Panel>
        </div>
        {selected
          ? <TaskView key={generation + ":" + selected} id={selected} onSummary={upsert} onUnauthorized={unauthorized} onClose={() => onSelect(undefined)} />
          : <Panel title="Task"><p className="text-sm text-muted-foreground">Choose a task to see its result, or start a new one.</p></Panel>}
      </div>
    </div>
  );
}

function NewTask({ onCreated, onUnauthorized }: { onCreated: (s: TaskSummary) => void; onUnauthorized: () => void }) {
  const [capability, setCapability] = useState<Capability>("AUTO");
  const [task, setTask] = useState<Task | "">("");
  const [input, setInput] = useState("");
  const [draftId, setDraftId] = useState(newId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const medical = capability === "HEALTHCARE" || (capability === "AUTO" && task === "chest-xray");
  const imageInput = capability === "IMAGE" || medical || input.startsWith("data:image/");
  const limit = imageInput ? 7_000_000 : 10_000;
  // A new ID whenever the payload changes; an unchanged retry reuses the ID, so a lost response never creates a duplicate.
  const edit = (f: () => void) => { f(); setDraftId(newId()); setError(null); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const sentTask = capability === "AUTO" ? (task || undefined) : medical ? "chest-xray" : undefined;
      const s = await workspace.submit({ id: draftId, capability, input, ...(sentTask ? { task: sentTask } : {}) });
      setInput(""); setDraftId(newId());
      onCreated(s);
    } catch (err) {
      if (err instanceof WorkspaceError && err.status === 401) onUnauthorized(); else setError((err as Error).message);
    } finally { setBusy(false); }
  };
  return (
    <Panel title="New task">
      <form onSubmit={submit}>
        <div className="mb-3 flex flex-wrap gap-2">
          {CAPS.map((c) => (
            <button key={c.id} type="button" disabled={busy} aria-pressed={capability === c.id}
              onClick={() => edit(() => { setCapability(c.id); setInput(""); })}
              className={cn("rounded-[3px] border px-2 py-0.5 text-[12px]", capability === c.id ? "border-leaf/60 text-leaf" : "hairline text-muted-foreground")}>{c.label}</button>
          ))}
        </div>
        {capability === "AUTO" && <label className="mb-3 block text-sm">Task
          <select aria-label="Task type" value={task} disabled={busy} onChange={e => edit(() => setTask(e.target.value as Task | ""))} className="ml-3 rounded border hairline bg-background p-2">
            <option value="">Detect text, code or image</option>
            <option value="sentiment-analysis">Text sentiment</option>
            <option value="code-language">Code language</option>
            <option value="image-classification">General image classification</option>
            <option value="chest-xray">Healthcare · chest X-ray</option>
          </select>
        </label>}
        {medical && <p className="mb-3 text-sm text-muted-foreground">Research demonstration only, not a diagnosis. Upload a frontal chest X-ray without personal identifiers.</p>}
        {["AUTO", "IMAGE", "HEALTHCARE"].includes(capability) && <label className="mb-3 block text-sm">
          {medical ? "Upload chest X-ray" : "Upload image"} (PNG/JPEG, up to 5 MB)
          <input className="mt-2 block w-full" aria-label="Upload task image" type="file" accept="image/png,image/jpeg" disabled={busy}
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) readImage(f).then(d => edit(() => setInput(d)), err => setError((err as Error).message)); }} />
        </label>}
        {input.startsWith("data:image/")
          ? <div className="flex items-center justify-between rounded border hairline p-2 text-sm"><span>Image ready ({Math.round(input.length / 1024)} KB encoded)</span>
              <button type="button" className="text-[12px] underline" onClick={() => edit(() => setInput(""))}>Remove</button></div>
          : <textarea aria-label="Task input" rows={4} value={input} disabled={busy} onChange={e => edit(() => setInput(e.target.value))}
              placeholder={capability === "CODE" ? "Paste a code snippet" : imageInput ? "Upload an image" : "Enter text, code or upload an image"}
              className="w-full resize-none rounded-[4px] border hairline bg-transparent p-3 text-[14px] outline-none focus:border-foreground/30" />}
        {input.length > limit && <p className="mt-2 text-sm text-destructive">Input is too long ({input.length.toLocaleString()} of {limit.toLocaleString()} characters).</p>}
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
        <div className="mt-3 flex justify-end">
          <button type="submit" disabled={busy || !input.trim() || input.length > limit}
            className="rounded-[3px] border border-leaf/60 px-4 py-1.5 text-[13px] text-leaf hover:bg-leaf hover:text-primary-foreground disabled:opacity-40">
            {busy ? "Saving…" : "Save and run"}
          </button>
        </div>
      </form>
    </Panel>
  );
}

function TaskView({ id, onSummary, onUnauthorized, onClose }: { id: string; onSummary: (s: TaskSummary) => void; onUnauthorized: () => void; onClose: () => void }) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [questionId, setQuestionId] = useState(newId);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const d = await workspace.detail(id);
      setDetail(d); setError(null); onSummary(d.summary);
    } catch (e) {
      if (e instanceof WorkspaceError && e.status === 401) onUnauthorized(); else setError((e as Error).message);
    }
  }, [id, onSummary, onUnauthorized]);
  useEffect(() => { void load(); }, [load]);
  usePoll(() => void load(), !!detail && isActive(detail.summary.state));
  const ask = async (text: string, qid: string) => {
    setAsking(true); setAskError(null);
    try {
      const u = await workspace.ask(id, { id: qid, question: text });
      setDetail(d => d && { ...d, updates: [...d.updates.filter(x => x.id !== u.id), u] });
      setQuestion(""); setQuestionId(newId());
    } catch (e) {
      if (e instanceof WorkspaceError && e.status === 401) onUnauthorized(); else setAskError((e as Error).message);
    } finally { setAsking(false); }
  };
  const closeButton = <button type="button" className="micro underline" onClick={onClose}>Close</button>;
  if (!detail) return <Panel title="Task" right={closeButton}>{error ? <p role="alert" className="text-sm text-destructive">{error}</p> : <p className="text-sm text-muted-foreground">Loading task…</p>}</Panel>;
  const { summary, result } = detail;
  return (
    <Panel title="Task" right={closeButton}>
      <div className="space-y-4">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg break-words">{summary.title}</h2><TaskBadge state={summary.state} /></div>
          <p className="micro mt-1">Started {when(summary.createdMs)} · updated {when(summary.updatedMs)} · {detail.capability}{detail.task ? ` · ${detail.task}` : ""}</p>
          {error && <p role="alert" className="mt-1 text-[12px] text-destructive">Could not refresh: {error}</p>}
        </div>
        {detail.input !== summary.title && <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border hairline p-2 text-[12px]">{detail.input}</pre>}
        {isActive(summary.state) && <p className="text-sm text-muted-foreground">{summary.state === "QUEUED" ? "Waiting for a worker." : "A worker is running this task."} You can close this page and come back later, from this or another device.</p>}
        {summary.state === "FAILED" && <p role="alert" className="text-sm text-destructive">{detail.error || "The task failed."}</p>}
        {result && <div className="space-y-3 border-t hairline pt-3">
          <HealthcareNotice result={result} />
          <div><div className="num text-4xl break-words">{result.prediction.label}</div>
            <div className="micro mt-2">score {result.prediction.score.toFixed(3)}{typeof result.totalLatencyMs === "number" ? ` · ${result.totalLatencyMs}ms` : ""}</div></div>
          {result.topK && <ul className="text-sm">{result.topK.map(p => <li key={p.label}>{p.label}: {p.score.toFixed(3)}</li>)}</ul>}
          <dl className="grid grid-cols-[90px_1fr] gap-y-1 font-mono text-[11px]">
            {([["model", [result.model, result.version].filter(Boolean).join(" ")], ["worker", result.worker], ["request", result.requestId]] as const).filter(([, v]) => v).map(([k, v]) => (
              <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="break-all">{v}</dd></div>
            ))}
          </dl>
          {result.routing && <RoutingDetails routing={result.routing} />}
        </div>}
        <div className="border-t hairline pt-3">
          <div className="micro mb-2">Ask about this task</div>
          {detail.updates.length > 0 && <ul className="mb-3 space-y-2" aria-label="Task updates">
            {detail.updates.map(u => <li key={u.id} className="text-sm"><p className="text-muted-foreground">{u.question}</p><p>{u.answer}</p><p className="micro">{when(u.createdMs)}</p></li>)}
          </ul>}
          <div className="mb-2 flex flex-wrap gap-2">
            {STATUS_QUESTIONS.map(q => <button key={q} type="button" disabled={asking} onClick={() => void ask(q, newId())}
              className="rounded-[3px] border hairline px-2 py-0.5 text-[12px] text-muted-foreground hover:text-foreground">{q}</button>)}
          </div>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (question.trim()) void ask(question.trim(), questionId); }}>
            <input aria-label="Question about this task" value={question} maxLength={500} disabled={asking}
              onChange={e => { setQuestion(e.target.value); setQuestionId(newId()); }} placeholder="Ask for an update"
              className="min-w-0 flex-1 rounded border hairline bg-transparent p-2 text-sm" />
            <button type="submit" disabled={asking || !question.trim()} className="rounded-[3px] border border-leaf/60 px-3 text-[13px] text-leaf disabled:opacity-40">{asking ? "…" : "Ask"}</button>
          </form>
          {askError && <p role="alert" className="mt-2 text-sm text-destructive">{askError}</p>}
          <p className="micro mt-2">Answers describe the task's saved status.</p>
        </div>
      </div>
    </Panel>
  );
}
