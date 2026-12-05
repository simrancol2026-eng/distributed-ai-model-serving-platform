import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { PageTitle, Shell } from "@/components/nexus/Shell";
import { WorkspaceAccount } from "@/components/nexus/WorkspaceAccount";
import { Button } from "@/components/ui/button";
import { getWorkspaceAccount, isApiConfigured, logoutWorkspaceAccount } from "@/lib/api";

export const Route = createFileRoute("/login")({
  head: () => ({ meta: [
    { title: "Workspace Account — NEXUS AI Operations" },
    { name: "description", content: "Sign in or create a workspace account for Nexus AI Operations." },
    { property: "og:title", content: "Workspace Account — NEXUS AI Operations" },
    { property: "og:description", content: "Sign in or create a workspace account for Nexus AI Operations." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: WorkspaceAccountPage,
});

function WorkspaceAccountPage() {
  const [username, setUsername] = useState<string | null>(null);
  const [checking, setChecking] = useState(isApiConfigured());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  useEffect(() => {
    if (!isApiConfigured()) return;
    let active = true;
    void getWorkspaceAccount().then((user) => {
      if (active) setUsername(user?.username ?? null);
    }).catch((error: unknown) => {
      if (active) setError(error instanceof Error ? error.message : "Account service unavailable.");
    }).finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  async function signOut() {
    setPending(true);
    setError("");
    try {
      await queryClient.cancelQueries();
      queryClient.clear();
      await logoutWorkspaceAccount();
      setUsername(null);
      await navigate({ to: "/login", replace: true });
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "Sign out failed. Please try again.");
    } finally { setPending(false); }
  }

  return <Shell>
    <div className="mx-auto w-full max-w-md py-6 sm:py-12">
      <PageTitle eyebrow="Nexus AI Operations" title="Workspace account" />
      {error && <p role="alert" className="mb-5 break-words text-sm text-destructive">{error}</p>}
      {checking ? <p role="status" className="text-sm text-muted-foreground">Checking account…</p>
        : username ? <div className="space-y-5">
          <p role="status" className="break-all text-sm">Signed in as <span className="text-leaf">{username}</span></p>
          <Button variant="outline" disabled={pending} onClick={() => void signOut()} className="h-11 w-full font-normal"><LogOut aria-hidden="true" />{pending ? "Signing out…" : "Sign out"}</Button>
        </div>
        : <WorkspaceAccount onAuthenticated={(name) => { setError(""); setUsername(name); }} />}
    </div>
  </Shell>;
}
