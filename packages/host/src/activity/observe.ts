import { redactText, redactValue } from "./capture.js";
import type {
  CaptureFlags,
  HistoryConsumer,
  HostActivity,
  HostActivityEvent,
  HostActivityLevel,
  OperationalActivity,
  OperationalConsumer,
  PublishActivityEvent,
} from "./events.js";
import { consoleOperationalLogger } from "./operational.js";

export interface CreateHostActivityOptions {
  level?: HostActivityLevel;
  capture?: Partial<CaptureFlags>;
  secrets?: readonly string[];
  operational?: OperationalConsumer;
  diagnostic?: OperationalConsumer;
  history?: HistoryConsumer;
}

export function emitHostActivity(
  activity: HostActivity | undefined,
  event: PublishActivityEvent,
): void {
  if (!activity) return;
  try {
    activity.publish(event);
  } catch {}
}

function stamp(event: PublishActivityEvent): HostActivityEvent {
  return { ...event, at: event.at ?? Date.now() } as HostActivityEvent;
}

function deliver(run: (() => void | Promise<void>) | undefined): void {
  if (!run) return;
  try {
    void Promise.resolve(run()).catch(() => {});
  } catch {}
}

export function createHostActivity(
  options: CreateHostActivityOptions = {},
): HostActivity {
  const level = options.level ?? "info";
  const history = options.history;
  const capture: CaptureFlags = {
    arguments: !!history && options.capture?.arguments === true,
    output: !!history && options.capture?.output === true,
    errors: !!history && options.capture?.errors === true,
  };
  const secrets = options.secrets ?? [];
  const log = consoleOperationalLogger(level);
  const operational = options.operational;
  const diagnostic = options.diagnostic;
  let activeCalls = 0;

  function project(event: HostActivityEvent): HostActivityEvent {
    if ("toolName" in event) {
      event = { ...event, toolName: redactText(event.toolName, secrets).slice(0, 512) };
    }
    if ("serverName" in event) {
      event = { ...event, serverName: redactText(event.serverName, secrets).slice(0, 512) };
    }
    switch (event.type) {
      case "call.started":
        return {
          ...event,
          arguments: capture.arguments
            ? redactValue(event.arguments, secrets)
            : undefined,
        };
      case "call.ended":
        return {
          ...event,
          output: capture.output ? redactValue(event.output, secrets) : undefined,
          detail: capture.errors ? redactValue(event.detail, secrets) : undefined,
        };
      case "host.config_reload_failed":
        return {
          ...event,
          detail: capture.errors ? redactValue(event.detail, secrets) : undefined,
        };
      default:
        return event;
    }
  }

  function toOperational(event: HostActivityEvent): OperationalActivity {
    const base = { type: event.type, at: event.at };
    switch (event.type) {
      case "call.started":
        return { ...base, activeCalls };
      case "call.ended":
        return {
          ...base,
          outcome: event.outcome,
          durationMs: event.durationMs,
          activeCalls,
        };
      case "gateway.connecting":
        return { ...base, attempt: event.attempt };
      case "gateway.fatal":
      case "host.config_reload_failed":
      case "mcp.failed":
        return { ...base, outcome: event.outcome };
      case "mcp.started":
      case "mcp.catalog_changed":
        return { ...base, toolCount: event.toolCount };
      default:
        return base;
    }
  }

  function track(event: HostActivityEvent): void {
    if (event.type === "call.started") {
      activeCalls += 1;
    } else if (event.type === "call.ended") {
      activeCalls = activeCalls > 0 ? activeCalls - 1 : 0;
    }
  }

  return {
    capture,
    publish(event) {
      const recorded = stamp(event);
      track(recorded);
      const operationalEvent = toOperational(recorded);
      if (level !== "off") deliver(() => log(operationalEvent));
      if (operational) deliver(() => operational({ ...operationalEvent }));
      if (diagnostic) deliver(() => diagnostic({ ...operationalEvent }));
      if (history) deliver(() => history(project(recorded)));
    },
  };
}
