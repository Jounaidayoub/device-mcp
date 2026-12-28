const status = document.querySelector("[data-status]");

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: { "content-type": "application/json", ...options.headers },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = isRecord(data)
      ? data.message ?? data.error_description ?? data.error
      : undefined;
    throw new Error(typeof message === "string" ? message : `Request failed (${response.status})`);
  }
  return data;
}

function showError(error) {
  if (status) status.textContent = error.message;
}

async function requireSession() {
  const session = await request("/api/auth/get-session");
  if (session !== null) {
    if (!isRecord(session) || !isRecord(session.user) || !isRecord(session.session)) {
      throw new Error("Invalid session response.");
    }
    return true;
  }
  const callbackURL = `${location.pathname}${location.search}`;
  const signInUrl = new URL("/sign-in", location.origin);
  signInUrl.searchParams.set("callbackURL", callbackURL);
  if (location.pathname === "/consent") signInUrl.searchParams.set("oauth_query", location.search.slice(1));
  location.assign(signInUrl);
  return false;
}

const authForm = document.querySelector("[data-auth]");
if (authForm) {
  authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(authForm);
    const signUp = authForm.dataset.auth === "sign-up";
    const payload = Object.fromEntries(form.entries());
    const query = new URL(location.href).searchParams;
    const oauthQuery = query.get("oauth_query") ?? (query.has("client_id") ? location.search.slice(1) : "");
    if (oauthQuery) payload.oauth_query = oauthQuery;
    const endpoint = signUp ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
    try {
      const result = await request(endpoint, { method: "POST", body: JSON.stringify(payload) });
      if (!isRecord(result) || (result.url != null && typeof result.url !== "string")) {
        throw new Error("Invalid sign-in response.");
      }
      if (result.url) {
        location.assign(result.url);
        return;
      }
      const callbackURL = new URL(location.href).searchParams.get("callbackURL") ?? "/dashboard";
      const next = new URL(callbackURL, location.origin);
      location.assign(next.origin === location.origin ? next.href : "/dashboard");
    } catch (error) {
      showError(error);
    }
  });
}

const consentForm = document.querySelector("[data-consent]");
if (consentForm) {
  requireSession().catch(showError);
  consentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!(await requireSession())) return;
    const decision = event.submitter?.value === "yes";
    const oauthQuery = location.search.slice(1);
    if (!oauthQuery) {
      showError(new Error("Missing OAuth consent query."));
      return;
    }
    try {
      const result = await request("/api/auth/oauth2/consent", {
        method: "POST",
        body: JSON.stringify({ oauth_query: oauthQuery, accept: decision }),
      });
      if (!isRecord(result) || (result.url != null && typeof result.url !== "string")) {
        throw new Error("Invalid consent response.");
      }
      if (result.url) location.assign(result.url);
      else if (result.redirect === true) location.reload();
      else status.textContent = decision ? "Access approved." : "Access denied.";
    } catch (error) {
      showError(error);
    }
  });
}

const deviceForm = document.querySelector("[data-device]");
if (deviceForm) {
  const codeField = deviceForm.elements.namedItem("user_code");
  codeField.value = new URL(location.href).searchParams.get("user_code") ?? "";
  const loadDevice = async () => {
    if (!(await requireSession())) return;
    const userCode = codeField.value.trim();
    if (!userCode) throw new Error("Enter the code shown by your CLI.");
    const query = new URLSearchParams({ user_code: userCode });
    const data = await request(`/api/auth/device?${query}`);
    if (!isRecord(data) || typeof data.status !== "string") {
      throw new Error("Invalid device authorization response.");
    }
    if (data.status !== "pending") throw new Error(`This code is ${data.status}.`);
    if (typeof data.user_code !== "string") {
      throw new Error("Invalid device authorization response.");
    }
    const clientId = typeof data.client_id === "string" ? data.client_id : "";
    const scope = typeof data.scope === "string" ? data.scope : "";
    document.querySelector("[data-device-info]").textContent = `Code ${data.user_code}${clientId ? ` · Client ${clientId}` : ""}${scope ? ` · Permissions ${scope}` : ""}`;
    document.querySelector("[data-device-details]").hidden = false;
    document.querySelector("[data-approve]").dataset.userCode = userCode;
  };
  deviceForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await loadDevice();
      status.textContent = "Code verified. Review the request and approve it.";
    } catch (error) {
      showError(error);
    }
  });
  if (codeField.value) deviceForm.requestSubmit();
  document.querySelector("[data-approve]").addEventListener("click", async (event) => {
    try {
      const result = await request("/api/auth/device/approve", {
        method: "POST",
        body: JSON.stringify({ userCode: event.currentTarget.dataset.userCode }),
      });
      if (!isRecord(result) || result.success !== true) {
        throw new Error("Invalid device approval response.");
      }
      status.textContent = "Device approved. You can return to your CLI.";
      document.querySelector("[data-device-details]").hidden = true;
    } catch (error) {
      showError(error);
    }
  });
}

const devicesList = document.querySelector("[data-devices]");
if (devicesList) {
  const loadDevices = async () => {
    const devices = await request("/devices");
    if (!Array.isArray(devices) || devices.some((device) =>
      !isRecord(device) ||
      typeof device.id !== "string" ||
      typeof device.name !== "string" ||
      typeof device.platform !== "string" ||
      typeof device.online !== "boolean" ||
      (typeof device.createdAt !== "string" && typeof device.createdAt !== "number") ||
      !Number.isFinite(new Date(device.createdAt).getTime())
    )) {
      throw new Error("Invalid devices response.");
    }
    devicesList.replaceChildren();
    for (const device of devices) {
      const item = document.createElement("li");
      const createdAt = new Date(device.createdAt).toLocaleString();
      const label = document.createElement("span");
      label.textContent = `${device.name} · ${device.platform} · ${device.online ? "Online" : "Offline"} · Added ${createdAt}`;
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "secondary";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", async () => {
        revoke.disabled = true;
        try {
          await request(`/devices/${encodeURIComponent(device.id)}`, { method: "DELETE" });
          await loadDevices();
        } catch (error) {
          revoke.disabled = false;
          showError(error);
        }
      });
      item.append(label, " ", revoke);
      devicesList.append(item);
    }
    status.textContent = devices.length === 0 ? "No devices connected yet." : "";
  };
  loadDevices().catch((error) => {
    if (error.message === "unauthorized") location.assign("/sign-in?callbackURL=%2Fdashboard");
    else showError(error);
  });
}

document.querySelector("[data-sign-out]")?.addEventListener("click", async () => {
  try {
    await request("/api/auth/sign-out", { method: "POST", body: "{}" });
    location.assign("/sign-in");
  } catch (error) {
    showError(error);
  }
});
