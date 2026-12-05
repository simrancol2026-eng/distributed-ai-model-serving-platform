import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";

vi.hoisted(() => {
  vi.stubEnv("VITE_API_BASE_URL", "http://api.test");
});

import { WorkspaceScreen } from "@/components/nexus/screens";
import { newId, workspace, WorkspaceError, type TaskSummary } from "@/lib/api";
import { routeTree } from "@/routeTree.gen";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TASK_ID = "11111111-2222-4333-8444-555555555555";
const summary = (over: Partial<TaskSummary> = {}): TaskSummary => ({
  sequence: 7,
  id: TASK_ID,
  title: "I love this product",
  state: "QUEUED",
  createdMs: 1_764_000_000_000,
  updatedMs: 1_764_000_000_000,
  ...over,
});
const json = (status: number, value?: unknown) =>
  new Response(value === undefined ? "" : JSON.stringify(value), { status });

type Handler = (init: RequestInit, url: URL) => Response | Promise<Response>;
/** fetch stub keyed by "METHOD /path"; records every call. */
function backend(routes: Record<string, Handler>) {
  const calls: { key: string; init: RequestInit; url: URL }[] = [];
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const key = `${init.method ?? "GET"} ${url.pathname.replace("/api/workspace", "")}`;
    calls.push({ key, init, url });
    const handler = routes[key];
    if (!handler) throw new Error(`unexpected ${key}`);
    return handler(init, url);
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}
const sent = (init: RequestInit) => JSON.parse(String(init.body));

describe("workspace API client", () => {
  it("sends the session cookie, and the workspace header only on POST", async () => {
    const calls = backend({
      "GET /tasks": () => json(200, [summary()]),
      "POST /tasks": () => json(202, summary()),
    });
    await workspace.list();
    await workspace.submit({ id: TASK_ID, capability: "TEXT", input: "hi" });
    expect(calls.map((c) => c.init.credentials)).toEqual(["include", "include"]);
    expect((calls[0]!.init.headers as Record<string, string>)["X-Nexus-Workspace"]).toBeUndefined();
    expect((calls[1]!.init.headers as Record<string, string>)["X-Nexus-Workspace"]).toBe("1");
    expect(sent(calls[1]!.init)).toEqual({ id: TASK_ID, capability: "TEXT", input: "hi" });
  });
  it("pages with before=<sequence>", async () => {
    const calls = backend({ "GET /tasks": () => json(200, []) });
    await workspace.list(42);
    expect(calls[0]!.url.search).toBe("?before=42");
  });
  it("surfaces the server message and keeps the status", async () => {
    backend({
      "POST /tasks": () =>
        json(409, { message: "This submission ID already has different content." }),
    });
    const error = await workspace
      .submit({ id: TASK_ID, capability: "TEXT", input: "changed" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(WorkspaceError);
    expect(error.status).toBe(409);
    expect(error.message).toContain("different content");
  });
  it("explains a bare 403 (missing workspace header) instead of showing nothing", async () => {
    backend({ "POST /tasks": () => new Response("", { status: 403 }) });
    await expect(workspace.submit({ id: TASK_ID, capability: "TEXT", input: "x" })).rejects.toThrow(
      /refused/,
    );
  });
  it("makes valid v4 IDs without crypto.randomUUID (phones on plain HTTP)", () => {
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      const ids = new Set(Array.from({ length: 20 }, newId));
      expect(ids.size).toBe(20);
      for (const id of ids) expect(id).toMatch(UUID_V4);
    } finally {
      delete (crypto as { randomUUID?: unknown }).randomUUID;
    }
  });
});

describe("My Tasks screen", () => {
  it("drops a task-list response from before an account switch", async () => {
    let finishOldList: (response: Response) => void = () => {};
    let username = "first-account";
    let requestedOldList = false;
    backend({
      "GET /account": () => json(200, { username }),
      "POST /account/logout": () => new Response(null, { status: 204 }),
      "POST /account/login": (init) => {
        username = sent(init).username;
        return json(200, { username });
      },
      "GET /tasks": () => {
        if (username !== "first-account") return json(200, []);
        requestedOldList = true;
        return new Promise(resolve => { finishOldList = resolve; });
      },
    });
    render(<WorkspaceScreen onSelect={() => {}} />);
    await waitFor(() => expect(requestedOldList).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "second-account" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("second-account")).toBeInTheDocument();
    await act(async () => finishOldList(json(200, [summary({ title: "First account private task" })])));
    expect(screen.queryByText("First account private task")).toBeNull();
    expect(screen.getByText("No saved tasks yet.")).toBeInTheDocument();
  });

  it("shows sign-in when signed out, then the saved tasks after signing in", async () => {
    let signedIn = false;
    backend({
      "GET /account": () =>
        signedIn
          ? json(200, { username: "dhir" })
          : json(401, { message: "Sign in to your workspace." }),
      "POST /account/login": (init) => {
        expect(sent(init)).toEqual({ username: "dhir", password: "correct horse battery" });
        signedIn = true;
        return json(200, { username: "dhir" });
      },
      "GET /tasks": () => json(200, [summary({ state: "SUCCEEDED" })]),
    });
    render(<WorkspaceScreen onSelect={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "dhir" } });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("I love this product")).toBeInTheDocument();
    expect(screen.getByText("Done")).toBeInTheDocument();
    expect(screen.getByText("dhir")).toBeInTheDocument();
  });

  it("reuses the same task ID when retrying an unchanged submission, and a new one after an edit", async () => {
    let attempt = 0;
    const calls = backend({
      "GET /account": () => json(200, { username: "dhir" }),
      "GET /tasks": () => json(200, []),
      "POST /tasks": () => {
        attempt++;
        if (attempt === 1) throw new TypeError("network down");
        return json(202, summary());
      },
    });
    const onSelect = vi.fn();
    render(<WorkspaceScreen onSelect={onSelect} />);
    fireEvent.click(await screen.findByRole("button", { name: "Text" }));
    fireEvent.change(screen.getByLabelText("Task input"), {
      target: { value: "I love this product" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save and run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Could not reach the server/);
    fireEvent.click(screen.getByRole("button", { name: "Save and run" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(TASK_ID));
    const posts = calls.filter((c) => c.key === "POST /tasks").map((c) => sent(c.init));
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual(posts[1]);
    expect(posts[0]).toEqual({
      id: expect.stringMatching(UUID_V4),
      capability: "TEXT",
      input: "I love this product",
    });
    fireEvent.change(screen.getByLabelText("Task input"), { target: { value: "Another one" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and run" }));
    await waitFor(() => expect(calls.filter((c) => c.key === "POST /tasks")).toHaveLength(3));
    expect(sent(calls.at(-1)!.init).id).not.toBe(posts[0].id);
  });

  it("sends chest-xray for healthcare and blocks text over 10,000 characters", async () => {
    const calls = backend({
      "GET /account": () => json(200, { username: "dhir" }),
      "GET /tasks": () => json(200, []),
      "POST /tasks": () => json(202, summary({ title: "Image upload" })),
    });
    render(<WorkspaceScreen onSelect={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Task input"), {
      target: { value: "x".repeat(10_001) },
    });
    expect(screen.getByText(/Input is too long/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save and run" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Healthcare" }));
    fireEvent.change(screen.getByLabelText("Task input"), {
      target: { value: "data:image/png;base64,AAAA" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save and run" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /tasks")).toBe(true));
    expect(sent(calls.find((c) => c.key === "POST /tasks")!.init)).toMatchObject({
      capability: "HEALTHCARE",
      task: "chest-xray",
    });
  });

  it("polls a queued task until it finishes, shows the saved result and answers a status question", async () => {
    let polls = 0;
    const done = {
      summary: summary({ state: "SUCCEEDED", title: "Image upload", updatedMs: 1_764_000_060_000 }),
      capability: "HEALTHCARE",
      task: "chest-xray",
      input: "Image upload",
      error: null,
      updates: [],
      result: {
        prediction: { label: "Cardiomegaly", score: 0.281 },
        worker: "w",
        workerEndpoint: "e",
        model: "torchxrayvision/densenet121-res224-all",
        version: "v",
        totalLatencyMs: 20,
        requestId: "r",
        capability: "HEALTHCARE",
        researchOnly: true,
        scoreMeaning: "Independent model scores, not calibrated disease probabilities or diagnoses",
      },
    };
    const calls = backend({
      "GET /account": () => json(200, { username: "dhir" }),
      "GET /tasks": () => json(200, [summary({ title: "Image upload" })]),
      [`GET /tasks/${TASK_ID}`]: () =>
        ++polls < 2
          ? json(200, { ...done, summary: summary({ title: "Image upload" }), result: null })
          : json(200, done),
      [`POST /tasks/${TASK_ID}/updates`]: (init) =>
        json(200, {
          id: sent(init).id,
          question: sent(init).question,
          answer: "Your task finished. The model returned Cardiomegaly. Research use only.",
          createdMs: 1_764_000_090_000,
        }),
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<WorkspaceScreen selected={TASK_ID} onSelect={() => {}} />);
    expect(await screen.findByText(/Waiting for a worker/)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });
    expect(await screen.findByText("Cardiomegaly")).toBeInTheDocument();
    expect(screen.getByText(/not a diagnosis/)).toBeInTheDocument();
    const detailCalls = () => calls.filter((c) => c.key === `GET /tasks/${TASK_ID}`).length;
    const settled = detailCalls();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(detailCalls()).toBe(settled); // no polling once the task has finished
    fireEvent.click(screen.getByRole("button", { name: "Is my result ready?" }));
    expect(await screen.findByText(/model returned Cardiomegaly/)).toBeInTheDocument();
    const ask = calls.find((c) => c.key === `POST /tasks/${TASK_ID}/updates`)!;
    expect(sent(ask.init)).toEqual({
      id: expect.stringMatching(UUID_V4),
      question: "Is my result ready?",
    });
    expect((ask.init.headers as Record<string, string>)["X-Nexus-Workspace"]).toBe("1");
  });

  it("shows not found for another account's task and returns to sign-in when the session expires", async () => {
    let expired = false;
    backend({
      "GET /account": () =>
        expired
          ? json(401, { message: "Sign in to your workspace." })
          : json(200, { username: "simran" }),
      "GET /tasks": () =>
        expired ? json(401, { message: "Sign in to your workspace." }) : json(200, []),
      [`GET /tasks/${TASK_ID}`]: () => json(404, { message: "Task not found." }),
    });
    render(<WorkspaceScreen selected={TASK_ID} onSelect={() => {}} />);
    expect(await screen.findByText("Task not found.")).toBeInTheDocument();
    expired = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  });

  it("is reachable at /workspace", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
    expect(router.matchRoutes("/workspace").at(-1)?.routeId).not.toBe(rootRouteId);
  });
});
