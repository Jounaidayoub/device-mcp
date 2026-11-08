import { z } from "zod";
import { jsonObjectSchema, type JsonObject } from "./json.js";

export type ToolName = string;

export const toolNameSchema = z.string().min(1);

export interface ToolDefinition {
  name: ToolName;
  description: string;
  inputSchema: JsonObject;
}

export const toolDefinitionSchema: z.ZodType<ToolDefinition> = z.object({
  name: toolNameSchema,
  description: z.string(),
  inputSchema: jsonObjectSchema,
});

export function isToolName(value: unknown): value is ToolName {
  return toolNameSchema.safeParse(value).success;
}
