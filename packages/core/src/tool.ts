import { z } from "zod";
import type { ToolCallResult } from "./call.js";

export const toolNames = ["read", "bash", "edit", "write"] as const;
export type ToolName = (typeof toolNames)[number];

export const toolNameSchema = z.enum(toolNames);

export const readArgsSchema = z.object({
  path: z.string().min(1),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).optional(),
});
export type ReadArgs = z.infer<typeof readArgsSchema>;

export const bashArgsSchema = z.object({
  command: z.string().min(1),
  timeout: z.number().positive().optional(),
});
export type BashArgs = z.infer<typeof bashArgsSchema>;

export const editArgsSchema = z.object({
  path: z.string().min(1),
  edits: z
    .array(
      z.object({
        oldText: z.string().min(1),
        newText: z.string(),
      }),
    )
    .min(1),
});
export type EditArgs = z.infer<typeof editArgsSchema>;

export const writeArgsSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});
export type WriteArgs = z.infer<typeof writeArgsSchema>;

export const toolArgsSchemas = {
  read: readArgsSchema,
  bash: bashArgsSchema,
  edit: editArgsSchema,
  write: writeArgsSchema,
} as const satisfies Record<ToolName, z.ZodType>;

export type ToolArgsMap = {
  read: ReadArgs;
  bash: BashArgs;
  edit: EditArgs;
  write: WriteArgs;
};

export function validateToolArgs<T extends ToolName>(
  name: T,
  params: unknown,
): ToolArgsMap[T] {
  return toolArgsSchemas[name].parse(params) as ToolArgsMap[T];
}

export interface Tool<T extends ToolName = ToolName> {
  readonly name: T;
  execute(
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<ToolCallResult>;
}

export function makeTool<T extends ToolName>(
  name: T,
  handler: (
    toolCallId: string,
    params: ToolArgsMap[T],
    signal?: AbortSignal,
  ) => Promise<ToolCallResult>,
): Tool<T> {
  return {
    name,
    async execute(toolCallId, params, signal) {
      const parsed = validateToolArgs(name, params);
      return handler(toolCallId, parsed, signal);
    },
  };
}

export function isToolName(value: unknown): value is ToolName {
  return toolNameSchema.safeParse(value).success;
}
