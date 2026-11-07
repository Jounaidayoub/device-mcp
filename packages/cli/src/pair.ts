import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import qrcode from "qrcode-terminal";
import { saveCredential, type Credential } from "./credentials.js";
import { pairingLink } from "./transport.js";

export async function pairDevice(options: { token: string; gateway: string; pairingUrl: string; name?: string }): Promise<Credential> {
  const name = options.name ?? hostname();
  const deviceId = randomUUID();
  const link = pairingLink(options.pairingUrl, options.token);
  console.log(`device-mcp pairing — scan with phone to open:\n${link}\n`);
  qrcode.generate(link, { small: true });
  console.log(`\nPairing via gateway ${options.gateway} …`);
  let credential = options.token;
  let ownerId = "pending";
  try {
    const response = await fetch(`${options.gateway.replace(/\/$/, "")}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token: options.token, deviceId, name }),
    });
    if (response.ok) {
      const data = (await response.json()) as { credential?: string; ownerId?: string };
      if (data.credential) credential = data.credential;
      if (data.ownerId) ownerId = data.ownerId;
      console.log("Paired via gateway.");
    } else {
      console.log(`Gateway returned ${response.status} — storing setup token as credential for offline dev.`);
    }
  } catch {
    console.log("Gateway unreachable — storing setup token as credential for offline dev.");
  }
  const stored: Credential = {
    deviceId,
    credential,
    gatewayUrl: options.gateway,
    name,
    ownerId,
    pairedAt: new Date().toISOString(),
  };
  const path = await saveCredential(stored);
  console.log(`Credential stored at ${path} (0600).`);
  return stored;
}
