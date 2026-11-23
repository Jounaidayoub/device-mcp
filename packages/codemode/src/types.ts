import type {
  JsonObject,
  ToolCallResult,
  ToolDefinition,
} from "@device-mcp/core";

export interface CallableTool extends ToolDefinition {
  readonly pinned?: boolean;
  execute(args: JsonObject, signal: AbortSignal): Promise<ToolCallResult>;
}

export interface ToolNamespace {
  readonly name: string;
  readonly description?: string;
  readonly tools: readonly ToolEntry[];
}

export type ToolEntry = CallableTool | ToolNamespace;

export interface CodeModeOptions {
  readonly tokenBudget?: number;
  readonly timeoutMs?: number;
  readonly maxToolCalls?: number;
  readonly maxOutputBytes?: number;
}

export interface CodeModeTool {
  readonly definition: ToolDefinition;
  execute(code: string, signal?: AbortSignal): Promise<ToolCallResult>;
}

export function isToolNamespace(entry: ToolEntry): entry is ToolNamespace {
  return "tools" in entry && Array.isArray(entry.tools);
}
