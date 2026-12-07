import { afterEach, describe, expect, it, vi } from "vitest";
import { getWorkspaceAccount, loginWorkspaceAccount, logoutWorkspaceAccount, registerWorkspaceAccount, workspaceRegistrationSchema } from "@/lib/api";

const base = "https://api.example.test";
const credentials = { username: "Nexus.user-1_", password: "a".repeat(12) };
afterEach(() => vi.unstubAllGlobals());

describe("new account rules", () => {
  it("requires 3–64 username characters", () => {
    for (const length of [2, 65]) expect(workspaceRegistrationSchema.safeParse({ ...credentials, username: "a".repeat(length) }).success).toBe(false);
    for (const length of [3, 64]) expect(workspaceRegistrationSchema.safeParse({ ...credentials, username: "a".repeat(length) }).success).toBe(true);
  });
  it("allows only letters, digits, dots, dashes, and underscores", () => {
    expect(workspaceRegistrationSchema.safeParse(credentials).success).toBe(true);
    for (const username of ["abc def", "abc@def", "abc/def", "abcé"]) expect(workspaceRegistrationSchema.safeParse({ ...credentials, username }).success).toBe(false);
  });
  it("requires a letter or digit at the start", () => {
    for (const username of [".abc", "-abc", "_abc"]) expect(workspaceRegistrationSchema.safeParse({ ...credentials, username }).success).toBe(false);
    expect(workspaceRegistrationSchema.safeParse({ ...credentials, username: "1abc" }).success).toBe(true);
  });
  it("requires a 12–256 character password without trimming", () => {
    for (const length of [11, 257]) expect(workspaceRegistrationSchema.safeParse({ ...credentials, password: "a".repeat(length) }).success).toBe(false);
    for (const length of [12, 256]) expect(workspaceRegistrationSchema.safeParse({ ...credentials, password: " ".repeat(length) }).success).toBe(true);
  });
});

describe("workspace Spring API contract", () => {
  it.each([
    ["register", registerWorkspaceAccount, 201],
    ["login", loginWorkspaceAccount, 200],
  ] as const)("posts %s with workspace cookie credentials", async (path, helper, status) => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ username: "server-user" }), { status }));
    vi.stubGlobal("fetch", fetcher);
    await expect(helper(credentials, base)).resolves.toEqual({ username: "server-user" });
    expect(fetcher).toHaveBeenCalledWith(`${base}/api/workspace/account/${path}`, {
      method: "POST", credentials: "include", headers: { Accept: "application/json", "Content-Type": "application/json", "X-Nexus-Workspace": "1" }, body: JSON.stringify(credentials),
    });
  });
  it("reads current account and treats only 401 as signed out", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ username: "server-user" }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(getWorkspaceAccount(base)).resolves.toEqual({ username: "server-user" });
    expect(fetcher).toHaveBeenCalledWith(`${base}/api/workspace/account`, { method: "GET", credentials: "include", headers: { Accept: "application/json", "X-Nexus-Workspace": "1" } });
    fetcher.mockImplementation(async () => new Response(null, { status: 401 }));
    await expect(getWorkspaceAccount(base)).resolves.toBeNull();
    fetcher.mockImplementation(async () => new Response("Unavailable", { status: 503 }));
    await expect(getWorkspaceAccount(base)).rejects.toThrow("Unavailable");
  });
  it("logs out with POST and accepts 204", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(logoutWorkspaceAccount(base)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith(`${base}/api/workspace/account/logout`, { method: "POST", credentials: "include", headers: { Accept: "application/json", "X-Nexus-Workspace": "1" } });
  });
  it("surfaces server errors and rejects malformed success", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ message: "Username already exists" }), { status: 409 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(registerWorkspaceAccount(credentials, base)).rejects.toThrow("Username already exists");
    fetcher.mockImplementation(async () => new Response("{}", { status: 200 }));
    await expect(loginWorkspaceAccount(credentials, base)).rejects.toThrow("Malformed account response");
  });
  it("rejects unexpected success status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ username: "server-user" }), { status: 200 })));
    await expect(registerWorkspaceAccount(credentials, base)).rejects.toThrow("Unexpected account response status: 200");
  });
  it("validates registration before making requests and refuses an unset API", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(registerWorkspaceAccount({ ...credentials, password: "short" }, base)).rejects.toThrow();
    await expect(loginWorkspaceAccount(credentials, "")).rejects.toThrow("not configured");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
