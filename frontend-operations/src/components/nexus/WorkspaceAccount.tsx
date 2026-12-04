import { useId, useState, type FormEvent } from "react";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isApiConfigured, loginWorkspaceAccount, registerWorkspaceAccount, workspaceLoginSchema, workspaceRegistrationSchema } from "@/lib/api";

export function WorkspaceAccount({ onAuthenticated }: { onAuthenticated: (username: string) => void }) {
  const id = useId();
  const [mode, setMode] = useState("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ username?: string; password?: string }>({});
  const configured = isApiConfigured();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError("");
    setFieldErrors({});
    const parsed = (mode === "register" ? workspaceRegistrationSchema : workspaceLoginSchema).safeParse({ username, password });
    if (!parsed.success) {
      const errors = parsed.error.flatten().fieldErrors;
      setFieldErrors({ ...(errors.username?.[0] ? { username: errors.username[0] } : {}), ...(errors.password?.[0] ? { password: errors.password[0] } : {}) });
      return;
    }
    if (!configured) { setError("Account service unavailable — no API address configured."); return; }
    setPending(true);
    try {
      const user = await (mode === "register" ? registerWorkspaceAccount : loginWorkspaceAccount)(parsed.data);
      setPassword("");
      onAuthenticated(user.username);
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "Account request failed. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label="Workspace account" className="w-full max-w-md">
      <Tabs value={mode} onValueChange={(value) => { setMode(value); setPassword(""); setError(""); setFieldErrors({}); }}>
        <TabsList aria-label="Workspace account options" className="mb-6 grid h-11 w-full grid-cols-2 rounded-none border-b hairline bg-transparent p-0">
          <TabsTrigger value="login" disabled={pending} className="h-full rounded-none border-b border-transparent font-normal data-[state=active]:border-leaf data-[state=active]:bg-transparent data-[state=active]:shadow-none">Sign in</TabsTrigger>
          <TabsTrigger value="register" disabled={pending} className="h-full rounded-none border-b border-transparent font-normal data-[state=active]:border-leaf data-[state=active]:bg-transparent data-[state=active]:shadow-none">Create account</TabsTrigger>
        </TabsList>
        {["login", "register"].map((value) => (
          <TabsContent key={value} value={value}>
            <form onSubmit={submit} noValidate aria-busy={pending} className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor={`${id}-${value}-username`} className="font-normal">Username</Label>
                <Input id={`${id}-${value}-username`} name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={64} value={username} disabled={pending} onChange={(event) => setUsername(event.target.value)} aria-invalid={Boolean(fieldErrors.username)} aria-describedby={fieldErrors.username ? `${id}-${value}-username-error` : undefined} className="h-11 bg-card" />
                {fieldErrors.username && <p id={`${id}-${value}-username-error`} role="alert" className="text-xs leading-relaxed text-destructive">{fieldErrors.username}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${id}-${value}-password`} className="font-normal">Password</Label>
                <Input id={`${id}-${value}-password`} name="password" type="password" autoComplete={value === "register" ? "new-password" : "current-password"} required maxLength={256} value={password} disabled={pending} onChange={(event) => setPassword(event.target.value)} aria-invalid={Boolean(fieldErrors.password)} aria-describedby={fieldErrors.password ? `${id}-${value}-password-error` : undefined} className="h-11 bg-card" />
                {value === "register" && !fieldErrors.password && <p className="text-xs text-muted-foreground">Use at least 12 characters.</p>}
                {fieldErrors.password && <p id={`${id}-${value}-password-error`} role="alert" className="text-xs leading-relaxed text-destructive">{fieldErrors.password}</p>}
              </div>
              {!configured && <p role="status" className="text-sm text-muted-foreground">Account service unavailable — no API address configured.</p>}
              {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
              <Button type="submit" disabled={pending || !configured} className="h-11 w-full font-normal">
                {pending ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <ArrowRight aria-hidden="true" />}
                {pending ? (value === "register" ? "Creating account…" : "Signing in…") : value === "register" ? "Create account" : "Sign in"}
              </Button>
            </form>
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}
