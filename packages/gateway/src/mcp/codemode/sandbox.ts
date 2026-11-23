import { Runtime, type Diagnostic, type Json } from "psychoscript";

export interface ExecutionLimits {
  readonly timeoutMs?: number;
  readonly maxToolCalls?: number;
  readonly maxOutputBytes?: number;
}

export type SandboxDiagnostic = Diagnostic;

export type SandboxExecutionResult =
  | {
      readonly ok: true;
      readonly value: Json;
      readonly logs?: ReadonlyArray<string>;
      readonly warnings?: ReadonlyArray<SandboxDiagnostic>;
      readonly truncated?: boolean;
    }
  | {
      readonly ok: false;
      readonly error: SandboxDiagnostic;
      readonly logs?: ReadonlyArray<string>;
      readonly truncated?: boolean;
    };

export interface SandboxRunOptions {
  readonly limits?: ExecutionLimits;
  readonly signal?: AbortSignal;
}

export interface CodeSandbox {
  execute(
    code: string,
    globals: Readonly<Record<string, unknown>>,
    options?: SandboxRunOptions,
  ): Promise<SandboxExecutionResult>;
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "Interrupted")
  );
}

export function createPsychoscriptSandbox(): CodeSandbox {
  return {
    async execute(code, globals, options) {
      try {
        const runtime = Runtime.make({
          globals: () => globals,
          limits: {
            timeoutMs: options?.limits?.timeoutMs,
            maxOutputBytes: options?.limits?.maxOutputBytes,
          },
          translate: {
            functions: "drop",
            promises: "await",
          },
        });
        const result = await runtime.execute(code, {
          signal: options?.signal,
        });
        if (result.ok) {
          return {
            ok: true,
            value: result.value,
            ...(result.logs ? { logs: result.logs } : {}),
            ...(result.warnings ? { warnings: result.warnings } : {}),
            ...(result.truncated ? { truncated: result.truncated } : {}),
          };
        }
        return {
          ok: false,
          error: result.error,
          ...(result.logs ? { logs: result.logs } : {}),
          ...(result.truncated ? { truncated: result.truncated } : {}),
        };
      } catch (error) {
        if (isAbortError(error) || options?.signal?.aborted) {
          return {
            ok: false,
            error: {
              kind: "Aborted",
              message: "Execution aborted.",
            },
          };
        }
        return {
          ok: false,
          error: {
            kind: "ExecutionFailure",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  };
}
