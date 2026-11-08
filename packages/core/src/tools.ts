import { z } from "zod";

export const toolNames = ["read", "bash", "edit", "write"] as const;
export type ToolName = (typeof toolNames)[number];

export const toolNameSchema = z.enum(toolNames);

export function isToolName(value: unknown): value is ToolName {
  return toolNameSchema.safeParse(value).success;
}
