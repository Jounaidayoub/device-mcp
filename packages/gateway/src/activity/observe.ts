import type { Env } from "../env";
import { z } from "zod";
import { captureValue, protectText } from "./capture";
import { readActivityConfig, type ActivityLogLevel } from "./config";
import type {
  ActivityEvent,
  CaptureFlags,
  GatewayActivity,
  OperationalActivity,
  OperationalConsumer,
} from "./events";
import { persistActivity } from "./history";

const optionalText = z.string().optional().catch(undefined);
function ownerEvent(
  event: ActivityEvent,
  capture: CaptureFlags,
  secret: string,
): ActivityEvent {
  if ("deviceName" in event && event.deviceName !== undefined) {
    event = { ...event, deviceName: protectText(event.deviceName, secret).slice(0, 512) };
  }
  if ("platform" in event && event.platform !== undefined) {
    event = { ...event, platform: protectText(event.platform, secret).slice(0, 128) };
  }
  if ("toolName" in event) {
    event = { ...event, toolName: protectText(event.toolName, secret).slice(0, 512) };
  }
  switch (event.type) {
    case "execution.started": {
      const code = capture.code ? captureValue(event.code, secret) : undefined;
      return { ...event, code: optionalText.parse(code) };
    }
    case "call.started":
      return {
        ...event,
        arguments: capture.arguments
          ? captureValue(event.arguments, secret)
          : undefined,
      };
    case "execution.ended":
    case "call.ended":
      return {
        ...event,
        output: capture.output ? captureValue(event.output, secret) : undefined,
        detail: capture.errors ? captureValue(event.detail, secret) : undefined,
      };
    default:
      return event;
  }
}

function operationalEvent(event: ActivityEvent): OperationalActivity {
  if ("outcome" in event) {
    return { type: event.type, outcome: event.outcome, durationMs: event.durationMs };
  }
  return { type: event.type };
}

function operationalLogger(level: ActivityLogLevel): OperationalConsumer {
  return (event) => {
    if (level === "off") return;
    const failed = event.type === "activity.history_write_failed" ||
      (event.outcome !== undefined && event.outcome !== "succeeded");
    if (failed) {
      console.warn("gateway activity", event);
    } else if (
      level === "debug" || (level === "info" && !event.type.endsWith(".started"))
    ) {
      console.info("gateway activity", event);
    }
  };
}

export function createGatewayActivity(
  env: Env,
  schedule: (task: Promise<unknown>) => void,
  telemetry?: OperationalConsumer,
): GatewayActivity {
  const { capture, history, logLevel } = readActivityConfig(env);
  const secret = optionalText.parse(env.BETTER_AUTH_SECRET) ?? "";
  const log = operationalLogger(logLevel);

  function submit(consume: () => void | Promise<void>): void {
    const task = Promise.resolve().then(consume).catch(() => {});
    try {
      schedule(task);
    } catch {}
  }

  function report(event: OperationalActivity): void {
    if (logLevel !== "off") submit(() => log(event));
    if (telemetry) submit(() => telemetry(event));
  }

  return {
    capture,
    publish(event) {
      report(operationalEvent(event));
      if (!history || !event.ownerId) return;
      submit(async () => {
        try {
          await persistActivity(env, ownerEvent(event, capture, secret));
        } catch {
          report({ type: "activity.history_write_failed" });
        }
      });
    },
  };
}
