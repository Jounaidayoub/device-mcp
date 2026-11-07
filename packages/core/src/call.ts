import { z } from "zod";
import { InvalidWireError } from "./errors.js";
import { jsonObjectSchema } from "./tool.js";

export const toolNames = ["read", "bash", "edit", "write"] as const;
export type ToolName = (typeof toolNames)[number];

export const toolNameSchema = z.enum(toolNames);

export function isToolName(value: unknown): value is ToolName {
  return toolNameSchema.safeParse(value).success;
}

export const toolCallInputSchema = z.object({
  id: z.string().uuid(),
  name: toolNameSchema,
  arguments: jsonObjectSchema,
});
export type ToolCallInput = z.infer<typeof toolCallInputSchema>;

export const textContentSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});
export const imageContentSchema = z.object({
  type: z.literal("image"),
  data: z.string(),
  mimeType: z.string(),
});
export const contentSchema = z.union([textContentSchema, imageContentSchema]);
export type ToolCallContent = z.infer<typeof contentSchema>;

export const toolCallResultSchema = z.object({
  content: z.array(contentSchema),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
});
export type ToolCallResult = z.infer<typeof toolCallResultSchema>;

function invalidWire(what: string, cause: unknown): InvalidWireError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new InvalidWireError(`${what}: ${detail}`, cause);
}

export function parseToolCallInput(value: unknown): ToolCallInput {
  const parsed = toolCallInputSchema.safeParse(value);
  if (!parsed.success) throw invalidWire("ToolCallInput", parsed.error);
  return parsed.data;
}

export function parseToolCallResult(value: unknown): ToolCallResult {
  const parsed = toolCallResultSchema.safeParse(value);
  if (!parsed.success) throw invalidWire("ToolCallResult", parsed.error);
  return parsed.data;
}

export function textResult(
  text: string,
  options?: {
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  },
): ToolCallResult {
  return {
    content: [{ type: "text", text }],
    ...(options?.structuredContent !== undefined
      ? { structuredContent: options.structuredContent }
      : {}),
    ...(options?.isError !== undefined ? { isError: options.isError } : {}),
  };
}

export function errorResult(text: string): ToolCallResult {
  return textResult(text, { isError: true });
}
