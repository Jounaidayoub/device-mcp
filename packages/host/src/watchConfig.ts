import fs from "node:fs";

export interface WatchConfigOptions {
  path: string;
  onChange(): void;
  pollIntervalMs?: number;
  debounceMs?: number;
}

export interface ConfigWatcher {
  close(): void;
}

function readSnapshot(path: string): string | null {
  try {
    return fs.readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export function watchConfig(options: WatchConfigOptions): ConfigWatcher {
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const debounceMs = options.debounceMs ?? 200;
  let snapshot = readSnapshot(options.path);
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const clearDebounce = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };
  const pollTimer = setInterval(() => {
    if (closed) return;
    const next = readSnapshot(options.path);
    if (next === snapshot) return;
    snapshot = next;
    clearDebounce();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (closed) return;
      options.onChange();
    }, debounceMs);
  }, pollIntervalMs);
  pollTimer.unref();
  return {
    close(): void {
      if (closed) return;
      closed = true;
      clearInterval(pollTimer);
      clearDebounce();
    },
  };
}
