import {
  isCoreError,
  type JsonObject,
  type ToolCallContent,
  type ToolCallResult,
} from "@device-mcp/core";
import { formatLocation, Host } from "psychoscript";
import type { Device, UserDevices } from "../devices";
import { analyzeDeviceTools, countNamespaces } from "./namespace";
import {
  createPsychoscriptSandbox,
  type CodeSandbox,
  type ExecutionLimits,
} from "./sandbox";
import { searchTools, type SearchOptions, type SearchRequest } from "./search";

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_TOOL_CALLS = 25;
export const DEFAULT_MAX_OUTPUT_BYTES = 65_536;

export interface CodeModeOptions {
  readonly sandbox?: CodeSandbox;
  readonly limits?: ExecutionLimits;
  readonly catalogBudget?: number;
}

type ImageContent = Extract<ToolCallContent, { type: "image" }>;

function combineSignals(
  outer: AbortSignal,
  inner: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onAbort = () => {
    controller.abort();
  };
  if (outer.aborted || inner.aborted) {
    controller.abort();
    return { signal: controller.signal, cleanup: () => {} };
  }
  outer.addEventListener("abort", onAbort, { once: true });
  inner.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      outer.removeEventListener("abort", onAbort);
      inner.removeEventListener("abort", onAbort);
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseSearchArgs(args: readonly unknown[]): SearchRequest {
  if (args.length === 0 || args[0] === undefined) {
    return {};
  }
  if (typeof args[0] === "string") {
    const opts = isPlainObject(args[1]) ? (args[1] as SearchOptions) : {};
    return {
      query: args[0],
      device: typeof opts.device === "string" ? opts.device : undefined,
      namespace: typeof opts.namespace === "string" ? opts.namespace : undefined,
      limit: typeof opts.limit === "number" ? opts.limit : undefined,
      offset: typeof opts.offset === "number" ? opts.offset : undefined,
    };
  }
  if (isPlainObject(args[0])) {
    const input = args[0];
    return {
      query: typeof input.query === "string" ? input.query : undefined,
      device: typeof input.device === "string" ? input.device : undefined,
      namespace: typeof input.namespace === "string" ? input.namespace : undefined,
      limit: typeof input.limit === "number" ? input.limit : undefined,
      offset: typeof input.offset === "number" ? input.offset : undefined,
    };
  }
  throw Host.fail(
    "InvalidToolInput",
    'search expects a query string or an options object, e.g. search("read", { device: "laptop" }).',
  );
}

function extractText(result: ToolCallResult): string {
  return result.content
    .filter(
      (block): block is Extract<ToolCallContent, { type: "text" }> =>
        block.type === "text",
    )
    .map((block) => block.text)
    .join("\n");
}

function normalizeToolResult(
  result: ToolCallResult,
  capturedImages: ImageContent[],
): unknown {
  if (result.isError) {
    const message = extractText(result) || "Tool execution failed.";
    throw Host.fail("ToolFailure", message);
  }

  const imageRefs: Array<{
    type: "image";
    mimeType: string;
    captured: true;
    index: number;
  }> = [];

  for (const block of result.content) {
    if (block.type === "image") {
      const index = capturedImages.length;
      capturedImages.push(block);
      imageRefs.push({
        type: "image",
        mimeType: block.mimeType,
        captured: true,
        index,
      });
    }
  }

  if (result.structuredContent !== undefined) {
    return result.structuredContent;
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

function formatErrorMessage(error: unknown): string {
  if (isCoreError(error) || error instanceof Error) return error.message;
  return String(error);
}

function buildDeviceProxy(
  target: Device,
  outerSignal: AbortSignal,
  maxToolCalls: number,
  state: { count: number },
  capturedImages: ImageContent[],
): Record<string, unknown> {
  const proxy = Object.create(null) as Record<string, unknown>;
  const analyzed = analyzeDeviceTools(target.tools);

  const makeToolFn = (toolName: string) =>
    Host.fn(
      async (args, call) => {
        if (state.count >= maxToolCalls) {
          throw Host.fail(
            "ToolCallLimitExceeded",
            `Execution exceeded its tool-call limit of ${maxToolCalls}.`,
          );
        }
        const rawInput = args.length === 0 ? {} : args[0];
        if (args.length > 1 || (rawInput !== undefined && !isPlainObject(rawInput))) {
          throw Host.fail(
            "InvalidToolInput",
            `Tool '${toolName}' expects a single arguments object.`,
          );
        }
        state.count += 1;
        const combined = combineSignals(outerSignal, call.signal);
        try {
          const result = await target.call(
            toolName,
            (rawInput ?? {}) as JsonObject,
            combined.signal,
          );
          return normalizeToolResult(result, capturedImages);
        } catch (error) {
          if (error instanceof Host.Failure) throw error;
          throw Host.fail("ToolFailure", formatErrorMessage(error));
        } finally {
          combined.cleanup();
        }
      },
      { type: "async" },
    );

  const fnByName = new Map<string, ReturnType<typeof makeToolFn>>();
  for (const entry of analyzed) {
    const fn = makeToolFn(entry.tool.name);
    fnByName.set(entry.tool.name, fn);
    proxy[entry.tool.name] = fn;
  }

  for (const entry of analyzed) {
    if (!entry.nestedSegments || entry.nestedSegments.length < 2) continue;
    const fn = fnByName.get(entry.tool.name);
    if (!fn) continue;
    let cursor: Record<string, unknown> | undefined = proxy;
    for (let i = 0; i < entry.nestedSegments.length - 1; i++) {
      const seg = entry.nestedSegments[i]!;
      const current: unknown = Object.hasOwn(cursor, seg)
        ? cursor[seg]
        : undefined;
      if (current === undefined) {
        const next = Object.create(null) as Record<string, unknown>;
        cursor[seg] = next;
        cursor = next;
      } else if (isPlainObject(current)) {
        cursor = current;
      } else {
        cursor = undefined;
        break;
      }
    }
    if (cursor) {
      const leaf = entry.nestedSegments[entry.nestedSegments.length - 1]!;
      if (!Object.hasOwn(cursor, leaf)) {
        cursor[leaf] = fn;
      }
    }
  }

  return proxy;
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

function formatSuccessText(
  value: unknown,
  logs?: readonly string[],
  truncated?: boolean,
): string {
  const parts: string[] = [];
  if (logs && logs.length > 0) {
    parts.push(`Logs:\n${logs.join("\n")}`);
  }
  if (value !== undefined) {
    parts.push(serializeValue(value));
  }
  if (truncated) {
    parts.push("[output truncated]");
  }
  return parts.join("\n\n");
}

export async function executeCodeMode(
  userDevices: UserDevices,
  code: string,
  signal: AbortSignal,
  options: CodeModeOptions = {},
): Promise<ToolCallResult> {
  const sandbox = options.sandbox ?? createPsychoscriptSandbox();
  const timeoutMs = options.limits?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxToolCalls = options.limits?.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
  const maxOutputBytes =
    options.limits?.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  const callState = { count: 0 };
  const capturedImages: ImageContent[] = [];

  const globals: Record<string, unknown> = {
    devices: Host.fn(
      () =>
        userDevices.list().map((dev) => ({
          id: dev.id,
          name: dev.name,
          platform: dev.platform,
          online: dev.online,
          toolCount: dev.tools.length,
          namespaces: countNamespaces(dev.tools),
        })),
      { type: "sync-thenable" },
    ),
    search: Host.fn(
      (args) => searchTools(userDevices, parseSearchArgs(args)),
      { type: "sync-thenable" },
    ),
    device: Host.fn(
      (args) => {
        const idOrName = args[0];
        if (typeof idOrName !== "string" || idOrName.trim().length === 0) {
          throw Host.fail(
            "InvalidToolInput",
            'device(idOrName) expects a non-empty device id or name string.',
          );
        }
        try {
          const target = userDevices.resolve(idOrName);
          if (!target.online) {
            throw Host.fail(
              "DeviceUnavailable",
              `Device ${target.name} is offline.`,
            );
          }
          return buildDeviceProxy(
            target,
            signal,
            maxToolCalls,
            callState,
            capturedImages,
          );
        } catch (error) {
          if (error instanceof Host.Failure) throw error;
          throw Host.fail("DeviceUnavailable", formatErrorMessage(error));
        }
      },
      { type: "sync" },
    ),
  };

  const result = await sandbox.execute(code, globals, {
    limits: { timeoutMs, maxToolCalls, maxOutputBytes },
    signal,
  });

  if (result.ok) {
    const text = formatSuccessText(
      result.value,
      result.logs,
      result.truncated,
    );
    const content: ToolCallContent[] = [];
    if (text.length > 0 || capturedImages.length === 0) {
      content.push({ type: "text", text });
    }
    for (const image of capturedImages) {
      content.push(image);
    }
    return { content };
  }

  const location = formatLocation(result.error.location);
  const includeLocation =
    location.length > 0 && !result.error.message.includes(location);
  const header = `${result.error.kind}${includeLocation ? ` (${location})` : ""}: ${result.error.message}`;
  const lines = [header];
  if (result.error.suggestions && result.error.suggestions.length > 0) {
    lines.push(`Suggestions: ${result.error.suggestions.join(" ")}`);
  }
  if (result.logs && result.logs.length > 0) {
    lines.push(`Logs:\n${result.logs.join("\n")}`);
  }
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    isError: true,
  };
}
