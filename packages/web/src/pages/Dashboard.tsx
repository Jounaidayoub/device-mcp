import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Link } from "react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fetchDevices, gatewayUrl, isOffline, pairingUrl, requestSetupToken, revokeDevice, type DeviceListItem } from "@/lib/gateway.js";
import { fixtureCliCommand } from "../../dev/fixtures.js";

function UsbcPlug({ online }: { online: boolean }) {
  return (
    <div className="flex flex-col items-center">
      <div className={`usbc-shell flex h-7 w-12 items-center justify-center rounded-md border border-slate-300 ${online ? "" : "opacity-50"}`}>
        <div className="usbc-tongue h-2 w-6 rounded-full" />
      </div>
      <div className="cable w-10" />
      <span className={`size-2 rounded-full ${online ? "bg-emerald-500" : "bg-slate-300"}`} />
    </div>
  );
}

export function Dashboard() {
  const [devices, setDevices] = useState<DeviceListItem[]>([]);
  const [source, setSource] = useState("fixtures");
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState("");

  useEffect(() => {
    let alive = true;
    fetchDevices().then((result) => {
      if (!alive) return;
      setDevices(result.devices);
      setSource(result.source);
    });
    return () => {
      alive = false;
    };
  }, []);

  async function openPairing() {
    const result = await requestSetupToken();
    setToken(result.token);
    setExpiresAt(result.expiresAt);
    setOpen(true);
  }

  useEffect(() => {
    if (!token) return;
    const url = `${pairingUrl}/pair?token=${encodeURIComponent(token)}`;
    QRCode.toDataURL(url, { width: 200, margin: 1 }).then(setQr).catch(() => setQr(""));
  }, [token]);

  const pairingLink = token ? `${pairingUrl}/pair?token=${encodeURIComponent(token)}` : "";
  const cliCommand = token ? fixtureCliCommand(token) : "";

  function copy(text: string, label: string) {
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(label);
    window.setTimeout(() => setCopied(""), 1500);
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm text-muted-foreground">device-mcp</p>
          <h1 className="text-3xl font-semibold tracking-tight">Devices</h1>
          <p className="text-sm text-muted-foreground">
            {devices.filter((d) => d.online).length} online · {devices.length} total · {source === "fixtures" ? "offline fixtures" : gatewayUrl}
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button onClick={openPairing}>Add device</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add device</DialogTitle>
              <DialogDescription>Scan with your phone, or paste the command on the device. Token expires {expiresAt || "soon"}.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4">
              {qr ? <img src={qr} alt="Pairing QR code" className="size-48 rounded-lg border" /> : <p className="text-sm text-muted-foreground">Generating QR…</p>}
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                Pairing link
                <span className="flex gap-2">
                  <Input readOnly value={pairingLink} />
                  <Button variant="outline" onClick={() => copy(pairingLink, "link")}>{copied === "link" ? "Copied" : "Copy"}</Button>
                </span>
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                CLI command
                <span className="flex gap-2">
                  <Input readOnly value={cliCommand} />
                  <Button variant="outline" onClick={() => copy(cliCommand, "cmd")}>{copied === "cmd" ? "Copied" : "Copy"}</Button>
                </span>
              </label>
              <p className="text-xs text-muted-foreground">USB-C metaphor: the plug is the device, the cable is the outbound channel — no open ports needed.</p>
            </div>
          </DialogContent>
        </Dialog>
      </header>

      {devices.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No devices yet</CardTitle>
            <CardDescription>Plug in your first computer. It appears here when it connects.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {devices.map((device) => (
            <Card key={device.id}>
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <CardTitle>{device.name}</CardTitle>
                    <CardDescription>{device.platform} · {device.id}</CardDescription>
                  </div>
                  <Badge variant={device.online ? "default" : "secondary"}>{device.online ? "Online" : "Offline"}</Badge>
                </div>
              </CardHeader>
              <CardContent>
                <div className="flex flex-col gap-3">
                  <UsbcPlug online={device.online} />
                  <div className="flex flex-wrap gap-1.5">
                    {(device.tools ?? ["read", "bash", "edit", "write"]).map((tool) => (
                      <Badge key={tool} variant="outline">{tool}</Badge>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">Last seen: {device.lastSeen ?? "unknown"}</p>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => revokeDevice(device.id).then(() => setDevices((list) => list.filter((d) => d.id !== device.id)))}>Revoke</Button>
                    <Link to="/settings" className="text-sm text-primary underline-offset-4 hover:underline">Settings</Link>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Gateway: {gatewayUrl} {isOffline ? "· offline mode (fixtures)" : ""} · <Link to="/consent" className="underline">OAuth consent</Link> · <Link to="/sign-in" className="underline">Sign in</Link>
      </p>
    </div>
  );
}
