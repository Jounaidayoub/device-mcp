import {
  isCoreError,
  type JsonObject,
  type ToolCallContent,
  type ToolCallResult,
  type ToolDefinition,
} from "@device-mcp/core";
import {
  CodeMode,
  Namespace,
  searchSignature,
  Tool,
  toolError,
  toolExpression,
} from "@opencode/codemode";
import { Effect } from "effect";
import {
  estimateTokens,
  renderCatalogDescription,
  summarizeCatalogFromRuntime,
  type CatalogListing,
  type CatalogNamespaceSummary,
  type CatalogOptions,
  type CatalogSummary,
} from "./catalog.js";
import {
  isToolNamespace,
  type CallableTool,
  type CodeModeOptions,
  type CodeModeTool,
  type ToolEntry,
  type ToolNamespace,
} from "./types.js";

export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_TOOL_CALLS = 25;
export const DEFAULT_MAX_OUTPUT_BYTES = 65_536;
export const SEARCH_SIGNATURE = searchSignature;

export {
  estimateTokens,
  isToolNamespace,
  toolExpression,
  type CallableTool,
  type CatalogListing,
  type CatalogNamespaceSummary,
  type CatalogOptions,
  type CatalogSummary,
  type CodeModeOptions,
  type CodeModeTool,
  type ToolEntry,
  type ToolNamespace,
};

type ImageContent = Extract<ToolCallContent, { type: "image" }>;

type CapturedImageRef = {
  type: "image";
  mimeType: string;
  captured: true;
  index: number;
};

type OpenCodeTools = {
  [name: string]: Tool.Tool | Namespace.Namespace | OpenCodeTools;
};

const CODE_MODE_INPUT_SCHEMA = {
  type: "object",
  properties: {
    code: {
      type: "string",
      minLength: 1,
      description:
        "Plain JavaScript program to execute in the confined Code Mode runtime.",
    },
  },
  required: ["code"],
} as const;

function extractText(result: ToolCallResult): string {
  return result.content
    .filter(
      (block): block is Extract<ToolCallContent, { type: "text" }> =>
        block.type === "text",
    )
    .map((block) => block.text)
    .join("\n");
}

function sanitizeStructuredContent(
  value: unknown,
  capturedByData: ReadonlyMap<string, CapturedImageRef>,
): unknown {
  if (typeof value === "string") {
    const matched = capturedByData.get(value);
    return matched ? { ...matched } : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      sanitizeStructuredContent(item, capturedByData),
    );
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.type === "image" && typeof record.data === "string") {
      const matched = capturedByData.get(record.data);
      if (matched) {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(record)) {
          if (key === "data") continue;
          out[key] = sanitizeStructuredContent(entry, capturedByData);
        }
        out.type = "image";
        out.mimeType =
          typeof out.mimeType === "string" ? out.mimeType : matched.mimeType;
        out.captured = true;
        out.index = matched.index;
        return out;
      }
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      out[key] = sanitizeStructuredContent(entry, capturedByData);
    }
    return out;
  }
  return value;
}

function normalizeToolResult(
  result: ToolCallResult,
  capturedImages: ImageContent[] | undefined,
): unknown {
  if (result.isError) {
    const text = extractText(result);
    if (result.structuredContent !== undefined) {
      const details = serializeValue(result.structuredContent);
      throw toolError(text ? text + "\n" + details : details || "Tool execution failed.");
    }
    throw toolError(text || "Tool execution failed.");
  }

  const imageRefs: CapturedImageRef[] = [];
  const capturedByData = new Map<string, CapturedImageRef>();

  for (const block of result.content) {
    if (block.type === "image") {
      const index = capturedImages ? capturedImages.length : imageRefs.length;
      capturedImages?.push(block);
      const ref: CapturedImageRef = {
        type: "image",
        mimeType: block.mimeType,
        captured: true,
        index,
      };
      imageRefs.push(ref);
      if (block.data.length > 0 && !capturedByData.has(block.data)) {
        capturedByData.set(block.data, ref);
      }
    }
  }

  if (result.structuredContent !== undefined) {
    return imageRefs.length > 0 && capturedByData.size > 0
      ? sanitizeStructuredContent(result.structuredContent, capturedByData)
      : result.structuredContent;
  }

  const text = extractText(result);
  if (imageRefs.length > 0 && text.length === 0) {
    return imageRefs.length === 1 ? imageRefs[0] : { images: imageRefs };
  }
  if (imageRefs.length > 0) {
    return { text, images: imageRefs };
  }
  return text;
}

function errorMessage(error: unknown): string {
  if (isCoreError(error) || error instanceof Error) return error.message;
  return String(error);
}

type CompletedCallSummary = {
  tool: string;
  isError: boolean;
  preview: string;
};

function buildOpenCodeTools(
  entries: readonly ToolEntry[],
  runImages: Map<string, ImageContent[]>,
  runCompleted: Map<string, CompletedCallSummary[]>,
  pathPrefix = "",
): OpenCodeTools {
  const out: OpenCodeTools = {};
  for (const entry of entries) {
    if (isToolNamespace(entry)) {
      out[entry.name] = Namespace.make({
        ...(entry.description !== undefined
          ? { description: entry.description }
          : {}),
        tools: buildOpenCodeTools(entry.tools, runImages, runCompleted, pathPrefix ? `${pathPrefix}.${entry.name}` : entry.name),
      });
    } else {
      out[entry.name] = Tool.make({
        description: entry.description,
        input: entry.inputSchema as Tool.JsonSchema,
        output: {} as Tool.JsonSchema,
        execute: (input, context) =>
          Effect.tryPromise({
            try: async (signal) => {
              const args =
                input && typeof input === "object" && !Array.isArray(input)
                  ? (input as JsonObject)
                  : {};
              const result = await entry.execute(args, signal);
              const runId = context.key.split(":", 1)[0] ?? "";
              const toolPath = pathPrefix ? `${pathPrefix}.${entry.name}` : entry.name;
              const rawPreview = extractText(result).slice(0, 200);
              const completed = runCompleted.get(runId);
              if (completed) {
                completed.push({ tool: toolPath, isError: Boolean(result.isError), preview: rawPreview });
              }
              return normalizeToolResult(result, runImages.get(runId));
            },
            catch: (error) =>
              error instanceof Error ? error : toolError(errorMessage(error)),
          }),
      });
    }
  }
  return out;
}

function serializeValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? String(value) : serialized;
  } catch {
    return String(value);
  }
}

function formatResult(
  result: CodeMode.Result,
  capturedImages: readonly ImageContent[],
  completedCalls: readonly CompletedCallSummary[] = [],
): ToolCallResult {
  if (result.ok) {
    const parts: string[] = [];
    if (result.logs && result.logs.length > 0) {
      parts.push(`Logs:\n${result.logs.join("\n")}`);
    }
    if (
      result.value !== undefined &&
      !(result.value === null && result.logs && result.logs.length > 0)
    ) {
      parts.push(serializeValue(result.value));
    }
    if (result.warnings && result.warnings.length > 0) {
      parts.push(
        `Warnings:\n${result.warnings.map((w) => `- [${w.kind}] ${w.message}`).join("\n")}`,
      );
    }
    if (result.truncated) {
      parts.push("[output truncated]");
    }
    const text = parts.join("\n\n");
    const content: ToolCallContent[] = [];
    if (text.length > 0 || capturedImages.length === 0) {
      content.push({ type: "text", text });
    }
    for (const image of capturedImages) {
      content.push(image);
    }
    return { content };
  }

  const lines = [`${result.error.kind}: ${result.error.message}`];
  if (result.error.suggestions && result.error.suggestions.length > 0) {
    lines.push(`Suggestions: ${result.error.suggestions.join(" ")}`);
  }
  if (result.logs && result.logs.length > 0) {
    lines.push(`Logs:\n${result.logs.join("\n")}`);
  }
  if (result.error.kind === "TimeoutExceeded" && completedCalls.length > 0) {
    lines.push("Partial results before timeout:");
    for (const c of completedCalls.slice(-10)) {
      const status = c.isError ? "ERR" : "OK";
      const snippet = c.preview.replace(/\s+/g, " ").trim();
      lines.push(`- [${status}] ${c.tool}: ${snippet}`);
    }
  }
  if (result.truncated) {
    lines.push("[output truncated]");
  }
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    isError: true,
  };
}

export function summarizeCatalog(
  entries: readonly ToolEntry[],
  options: CatalogOptions = {},
): CatalogSummary {
  const runtime = CodeMode.make({
    tools: buildOpenCodeTools(entries, new Map(), new Map()),
  });
  return summarizeCatalogFromRuntime(runtime.catalog, entries, options);
}

export function renderCodeModeDescription(
  entries: readonly ToolEntry[],
  options: CatalogOptions = {},
): string {
  return renderCatalogDescription(summarizeCatalog(entries, options));
}

export function createCodeModeTool(
  entries: readonly ToolEntry[],
  options: CodeModeOptions = {},
): CodeModeTool {
  const runImages = new Map<string, ImageContent[]>();
  const runCompleted = new Map<string, CompletedCallSummary[]>();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  let runtime: CodeMode.Runtime | undefined;
  let initError: string | undefined;

  try {
    runtime = CodeMode.make({
      tools: buildOpenCodeTools(entries, runImages, runCompleted),
      limits: {
        timeoutMs,
        maxToolCalls,
        maxOutputBytes,
      },
    });
  } catch (error) {
    initError = errorMessage(error);
  }

  const description = runtime
    ? renderCatalogDescription(
        summarizeCatalogFromRuntime(runtime.catalog, entries, {
          budget: options.tokenBudget,
        }),
      )
    : renderCatalogDescription({ total: 0, complete: true, namespaces: [] });

  const definition: ToolDefinition = {
    name: "codemode",
    description,
    inputSchema: CODE_MODE_INPUT_SCHEMA,
  };

  return {
    definition,
    async execute(code: string, signal?: AbortSignal): Promise<ToolCallResult> {
      if (initError !== undefined || !runtime) {
        return {
          content: [{ type: "text", text: `ExecutionFailure: ${initError}` }],
          isError: true,
        };
      }
      if (typeof code !== "string" || code.trim().length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "InvalidToolInput: code must be a non-empty string.",
            },
          ],
          isError: true,
        };
      }
      const runId = crypto.randomUUID();
      const capturedImages: ImageContent[] = [];
      const completedCalls: CompletedCallSummary[] = [];
      runImages.set(runId, capturedImages);
      runCompleted.set(runId, completedCalls);
      try {
        const outcome = await Effect.runPromise(
          runtime.program(code, undefined, { runId }).run(),
          signal ? { signal } : undefined,
        );
        if (outcome.ok === "suspended") {
          return {
            content: [
              {
                type: "text",
                text: "ExecutionFailure: Program suspended unexpectedly.",
              },
            ],
            isError: true,
          };
        }
        return formatResult(outcome, capturedImages, completedCalls);
      } catch (error) {
        if (signal?.aborted) {
          return {
            content: [{ type: "text", text: "Aborted: Execution aborted." }],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `ExecutionFailure: ${errorMessage(error)}`,
            },
          ],
          isError: true,
        };
      } finally {
        runImages.delete(runId);
        runCompleted.delete(runId);
      }
    },
  };
}
