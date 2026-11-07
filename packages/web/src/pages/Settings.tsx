import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { gatewayUrl } from "@/lib/gateway.js";

export function Settings() {
  return (
    <div className="flex max-w-2xl flex-col gap-6 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <Card>
        <CardHeader>
          <CardTitle>Gateway</CardTitle>
          <CardDescription>Where the dashboard sends requests. Local, funnel, or tunnel — same UI.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <p className="font-mono">{gatewayUrl}</p>
          <p className="text-muted-foreground">Set <span className="font-mono">VITE_GATEWAY_URL</span> at build/dev time (for example <span className="font-mono">http://127.0.0.1:7331</span> or your tunnel URL). This placeholder will grow into account, transport, and pairing defaults.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Placeholder</CardTitle>
          <CardDescription>Access model, path policy, and per-device grants are deferred.</CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
