import { useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { signIn } from "@/lib/auth-client.js";

export function SignIn() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const navigate = useNavigate();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const result = await signIn.email({ email, password }).catch(() => null);
    if (result && !result.error) {
      navigate("/");
      return;
    }
    setError(result?.error?.message ?? "Sign-in is not wired to a server yet — use offline fixtures, or start the gateway.");
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6 py-16">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="usbc-shell flex h-9 w-14 items-center justify-center rounded-lg border border-slate-300"><div className="usbc-tongue h-2.5 w-8 rounded-full" /></div>
        <div className="cable w-12" />
        <h1 className="text-2xl font-semibold tracking-tight">Sign in to device-mcp</h1>
        <p className="text-sm text-muted-foreground">Better Auth handles identity. The server is wired later; the client points at the gateway.</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Welcome back</CardTitle>
          <CardDescription>Synthetic accounts only in offline dev.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm font-medium">Email<Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">Password<Input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" /></label>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <Button type="submit">Sign in</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
