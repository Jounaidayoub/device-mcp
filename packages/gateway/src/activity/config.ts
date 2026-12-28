import { z } from "zod";
import type { Env } from "../env";
import type { CaptureFlags } from "./events";

const logLevel = z.string().trim().toLowerCase()
  .pipe(z.enum(["off", "error", "info", "debug"]))
  .catch("info").default("info");
export type ActivityLogLevel = z.output<typeof logLevel>;

const flag = z.union([
  z.boolean(),
  z.string().trim().pipe(z.stringbool({ truthy: ["true", "1"], falsy: ["false", "0"] })),
]);
const captureFlag = flag.catch(false).default(false);
const historyFlag = z.union([z.string().trim().pipe(z.literal("")).transform(() => true), flag])
  .catch(false).default(true);

export function activityHistoryEnabled(env: Pick<Env, "GATEWAY_ACTIVITY_HISTORY">): boolean {
  return historyFlag.parse(env.GATEWAY_ACTIVITY_HISTORY);
}

export function readActivityConfig(env: Env): {
  history: boolean;
  logLevel: ActivityLogLevel;
  capture: CaptureFlags;
} {
  const history = activityHistoryEnabled(env);
  return {
    history,
    logLevel: logLevel.parse(env.GATEWAY_ACTIVITY_LOG_LEVEL),
    capture: {
      code: history && captureFlag.parse(env.GATEWAY_ACTIVITY_CAPTURE_CODE),
      arguments: history && captureFlag.parse(env.GATEWAY_ACTIVITY_CAPTURE_ARGUMENTS),
      output: history && captureFlag.parse(env.GATEWAY_ACTIVITY_CAPTURE_OUTPUT),
      errors: history && captureFlag.parse(env.GATEWAY_ACTIVITY_CAPTURE_ERRORS),
    },
  };
}
