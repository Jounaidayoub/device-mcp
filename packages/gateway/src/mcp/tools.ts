import { z } from "zod";
import type { JsonObject, ToolCallResult } from "@device-mcp/core";
import {
  executeCodeMode,
  renderCodeModeDescription,
  type CodeModeOptions,
} from "./codemode";
import type { UserDevices } from "./devices";

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  handler(args: JsonObject, signal: AbortSignal): Promise<ToolCallResult>;
}

const codeModeInputSchema = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      "JavaScript program to execute in the multi-device Code Mode sandbox.",
    ),
});

export function buildTools(
  devices: UserDevices,
  options: CodeModeOptions = {},
): ToolSpec[] {
  const codemode: ToolSpec = {
    name: "codemode",
    description: renderCodeModeDescription(devices, {
      budget: options.catalogBudget,
    }),
    inputSchema: codeModeInputSchema,
    async handler(args, signal) {
      const code = typeof args.code === "string" ? args.code : "";
      if (code.trim().length === 0) {
        return {
          content: [{ type: "text", text: "InvalidToolInput: code must be a non-empty string." }],
          isError: true,
        };
      }
      return executeCodeMode(devices, code, signal, options);
    },
  };

  return [codemode];
}
