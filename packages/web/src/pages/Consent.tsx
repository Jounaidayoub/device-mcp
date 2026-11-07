import { useSearchParams } from "react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function Consent() {
  const [params] = useSearchParams();
  const client = params.get("client_id") ?? "unknown-client";
  const scope = params.get("scope") ?? "devices:read devices:call";

  return (
    <div className="mx-auto flex max-w-lg flex-col gap-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Allow access?</h1>
      <Card>
        <CardHeader>
          <CardTitle>OAuth consent</CardTitle>
          <CardDescription>device-mcp delegates this to Better Auth MCP OAuth. This screen mirrors the consent the server will show.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Client</span>
            <span className="font-mono">{client}</span>
          </div>
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Scopes</span>
            <span className="flex flex-wrap gap-1.5">{scope.split(" ").filter(Boolean).map((s) => <Badge key={s} variant="outline">{s}</Badge>)}</span>
          </div>
          <p className="text-sm text-muted-foreground">The app will see all of your devices via <span className="font-mono">list_devices</span> and can call <span className="font-mono">read / bash / edit / write</span> on them. Plain English, no ports, no tunnels.</p>
          <div className="flex gap-2">
            <Button>Allow</Button>
            <Button variant="outline">Deny</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
