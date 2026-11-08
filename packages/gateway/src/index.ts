import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import { createAuth } from "./auth";
import { devices } from "./db/schema";
import type { Env } from "./env";

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ ok: true }));

app.on(["GET", "POST"], "/api/auth/*", (c) => {
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  return auth.handler(c.req.raw);
});

app.on(
  ["GET", "HEAD"],
  [
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ],
  (c) => {
    const auth = createAuth(c.env, new URL(c.req.url).origin);
    return auth.handler(c.req.raw);
  },
);

app.get("/sign-in", (c) =>
  c.html(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Sign in</title></head>
<body>
<h1>Sign in</h1>
<form id="form">
<label>Name <input name="name" autocomplete="name"></label>
<label>Email <input name="email" type="email" required autocomplete="email"></label>
<label>Password <input name="password" type="password" required autocomplete="current-password"></label>
<button type="submit" data-mode="sign-in">Sign in</button>
<button type="submit" data-mode="sign-up">Sign up</button>
</form>
<p id="status"></p>
<script>
const form = document.getElementById("form");
const status = document.getElementById("status");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const mode = event.submitter.dataset.mode;
  const data = new FormData(form);
  const path = mode === "sign-up" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: data.get("name") || undefined,
      email: data.get("email"),
      password: data.get("password"),
    }),
  });
  if (!res.ok) {
    status.textContent = "Authentication failed.";
    return;
  }
  const next = new URLSearchParams(location.search).get("next") || "/device";
  location.assign(next);
});
</script>
</body>
</html>`),
);

app.get("/consent", (c) =>
  c.html(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Consent</title></head>
<body>
<h1>Consent</h1>
<p id="client"></p>
<button id="approve">Approve</button>
<button id="deny">Deny</button>
<p id="status"></p>
<script>
const params = new URLSearchParams(location.search);
document.getElementById("client").textContent = "Client: " + (params.get("client_id") || "unknown");
async function decide(accept) {
  const res = await fetch("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ accept, oauth_query: location.search.replace(/^\\?/, "") }),
  });
  const data = await res.json().catch(() => null);
  const url = data && (data.url || data.redirect || data.location);
  if (url) {
    location.assign(url);
    return;
  }
  document.getElementById("status").textContent = res.ok ? "Done." : "Consent failed.";
}
document.getElementById("approve").addEventListener("click", () => decide(true));
document.getElementById("deny").addEventListener("click", () => decide(false));
</script>
</body>
</html>`),
);

app.get("/device", (c) =>
  c.html(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Device authorization</title></head>
<body>
<h1>Device authorization</h1>
<form id="form">
<label>User code <input name="user_code" required></label>
<button type="submit" data-mode="approve">Approve</button>
<button type="submit" data-mode="deny">Deny</button>
</form>
<p id="status"></p>
<script>
const params = new URLSearchParams(location.search);
const initialCode = params.get("user_code") || params.get("code") || "";
document.querySelector("input[name=user_code]").value = initialCode;
const status = document.getElementById("status");
if (initialCode) {
  fetch("/api/auth/device?user_code=" + encodeURIComponent(initialCode), {
    credentials: "include",
  }).then(async (res) => {
    status.textContent = res.ok ? "Ready. Approve or deny to continue." : "Device code not found or expired.";
  });
}
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const mode = event.submitter.dataset.mode;
  const user_code = new FormData(event.target).get("user_code");
  const res = await fetch("/api/auth/device/" + mode, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ user_code }),
  });
  status.textContent = res.ok ? "Done." : "Request failed.";
});
</script>
</body>
</html>`),
);

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

app.post("/devices/register", async (c) => {
  const auth = createAuth(c.env, new URL(c.req.url).origin);
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  const body = (await c.req.json().catch(() => null)) as {
    name?: unknown;
    platform?: unknown;
  } | null;
  if (
    !body ||
    typeof body.name !== "string" ||
    body.name.length === 0 ||
    typeof body.platform !== "string" ||
    body.platform.length === 0
  ) {
    return c.json({ error: "name and platform are required" }, 400);
  }
  const id = crypto.randomUUID();
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256Hex(token);
  const db = drizzle(c.env.DB);
  await db.insert(devices).values({
    id,
    name: body.name,
    platform: body.platform,
    ownerId: session.user.id,
    createdAt: new Date(),
    tokenHash,
  });
  return c.json({ id, name: body.name, platform: body.platform, token }, 201);
});

export default app;
