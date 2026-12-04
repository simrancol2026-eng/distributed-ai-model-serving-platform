import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceAccount } from "@/components/nexus/WorkspaceAccount";
import { isApiConfigured, loginWorkspaceAccount, registerWorkspaceAccount } from "@/lib/api";

vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(),
  isApiConfigured: vi.fn(() => true), loginWorkspaceAccount: vi.fn(), registerWorkspaceAccount: vi.fn(),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.mocked(isApiConfigured).mockReturnValue(true); });

describe("workspace forms", () => {
  it("waits for the real helper result before notifying the parent", async () => {
    let resolve: ((user: { username: string }) => void) | undefined;
    vi.mocked(loginWorkspaceAccount).mockImplementation(() => new Promise((done) => { resolve = done; }));
    const callback = vi.fn();
    render(<WorkspaceAccount onAuthenticated={callback} />);
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "test-user" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(callback).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();
    resolve?.({ username: "reported-user" });
    await waitFor(() => expect(callback).toHaveBeenCalledWith("reported-user"));
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });
  it("does not authenticate on a failed request and permits retry", async () => {
    vi.mocked(loginWorkspaceAccount).mockRejectedValue(new Error("Invalid credentials"));
    const callback = vi.fn();
    render(<WorkspaceAccount onAuthenticated={callback} />);
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "test-user" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("alert");
    expect(callback).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });
  it("blocks invalid new accounts before calling the API", async () => {
    render(<WorkspaceAccount onAuthenticated={vi.fn()} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Create account" }), { button: 0, ctrlKey: false });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "_ab" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(registerWorkspaceAccount).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Username")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Password")).toHaveAttribute("aria-invalid", "true");
  });
  it("disables account submissions without an API address", () => {
    vi.mocked(isApiConfigured).mockReturnValue(false);
    render(<WorkspaceAccount onAuthenticated={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    expect(loginWorkspaceAccount).not.toHaveBeenCalled();
  });
});
