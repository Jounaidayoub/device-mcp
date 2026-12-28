import { jsonValueSchema } from "@device-mcp/core";
import { z } from "zod";
import {
  activityOutcomeSchema,
  callEnded,
  callStarted,
  executionEnded,
  executionStarted,
  lifecycleEvent,
  oauthEvent,
} from "./event-metadata";

export type ActivityOutcome = z.infer<typeof activityOutcomeSchema>;

const completionCapture = {
  output: z.unknown().optional(),
  detail: z.unknown().optional(),
};

export const activityDataSchema = z.discriminatedUnion("type", [
  executionStarted.extend({ code: z.string().optional() }),
  executionEnded.extend(completionCapture),
  callStarted.extend({ arguments: jsonValueSchema.optional() }),
  callEnded.extend(completionCapture),
  lifecycleEvent.extend({ connectionId: z.string().optional() }),
  oauthEvent,
]);
export type ActivityData = z.infer<typeof activityDataSchema>;
export type ActivityEvent = ActivityData & { readonly ownerId: string };

export interface CaptureFlags {
  readonly code: boolean;
  readonly arguments: boolean;
  readonly output: boolean;
  readonly errors: boolean;
}

export interface GatewayActivity {
  readonly capture: CaptureFlags;
  publish(event: ActivityEvent): void;
}

export interface OperationalActivity {
  readonly type: ActivityEvent["type"] | "activity.history_write_failed";
  readonly outcome?: ActivityOutcome;
  readonly durationMs?: number;
}

export type OperationalConsumer = (
  event: OperationalActivity,
) => void | Promise<void>;
