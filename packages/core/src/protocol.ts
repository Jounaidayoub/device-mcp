import { z } from "zod";
import { toolCallInputSchema, toolCallResultSchema } from "./call.js";
import { deviceInfoSchema, type DeviceInfo } from "./device.js";
import { IdentityMismatchError, InvalidWireError } from "./errors.js";

export const helloMessageSchema = z.object({
  type: z.literal("hello"),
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
  callMessageSchema,
  resultMessageSchema,
  cancelMessageSchema,
]);
export type ProtocolMessage = z.infer<typeof protocolMessageSchema>;

export type HelloMessage = z.infer<typeof helloMessageSchema>;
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

export function assertHelloIdentity(
  hello: HelloMessage,
  authenticatedDeviceId: string,
): void {
  if (hello.info.id !== authenticatedDeviceId) {
    throw new IdentityMismatchError(authenticatedDeviceId, hello.info.id);
  }
}

export function helloInfo(message: ProtocolMessage): DeviceInfo | undefined {
  return message.type === "hello" ? message.info : undefined;
}
