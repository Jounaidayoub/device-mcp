import { z } from "zod";
import { toolCallInputSchema, toolCallResultSchema } from "./call.js";
import { deviceInfoSchema } from "./device.js";
import { InvalidWireError } from "./errors.js";

export const DEVICE_REPLACED_CLOSE_CODE = 4000;
export const DEVICE_REVOKED_CLOSE_CODE = 4001;

export const helloMessageSchema = z.object({
  type: z.literal("hello"),
  info: deviceInfoSchema,
});
export const hostChangedMessageSchema = z.object({
  type: z.literal("hostChanged"),
  info: deviceInfoSchema,
});
export const callMessageSchema = z.object({
  type: z.literal("call"),
  call: toolCallInputSchema,
});
export const resultMessageSchema = z.object({
  type: z.literal("result"),
  id: z.string().min(1),
  result: toolCallResultSchema,
});
export const cancelMessageSchema = z.object({
  type: z.literal("cancel"),
  id: z.string().min(1),
});

export const protocolMessageSchema = z.discriminatedUnion("type", [
  helloMessageSchema,
  hostChangedMessageSchema,
  callMessageSchema,
  resultMessageSchema,
  cancelMessageSchema,
]);
export type ProtocolMessage = z.infer<typeof protocolMessageSchema>;

export type HelloMessage = z.infer<typeof helloMessageSchema>;
export type HostChangedMessage = z.infer<typeof hostChangedMessageSchema>;
export type CallMessage = z.infer<typeof callMessageSchema>;
export type ResultMessage = z.infer<typeof resultMessageSchema>;
export type CancelMessage = z.infer<typeof cancelMessageSchema>;

export function parseProtocolMessage(value: unknown): ProtocolMessage {
  const parsed = protocolMessageSchema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidWireError(
      `ProtocolMessage: ${parsed.error.message}`,
      parsed.error,
    );
  }
  return parsed.data;
}

export function isProtocolMessage(value: unknown): value is ProtocolMessage {
  return protocolMessageSchema.safeParse(value).success;
}
