import { useSearchParams } from "react-router";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { gatewayUrl } from "@/lib/gateway.js";
import { fixtureCliCommand } from "../../dev/fixtures.js";

export function Pair() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  return (
    <div className="mx-auto flex max-w-lg flex-col gap-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Pair this device</h1>
      <Card>
        <CardHeader>
          <CardTitle>Setup token received</CardTitle>
          <CardDescription>On the computer, run the CLI command below. It stores a credential and opens the channel to the gateway.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <p className="break-all font-mono text-xs">{token || "(no token in URL)"}</p>
          <p className="break-all font-mono text-xs">{fixtureCliCommand(token)}</p>
          <p className="text-muted-foreground">Gateway: {gatewayUrl}. Transport: WebSocket outbound by default, or HTTP server with <span className="font-mono">--mode http</span>. See the CLI help.</p>
        </CardContent>
      </Card>
    </div>
  );
}
