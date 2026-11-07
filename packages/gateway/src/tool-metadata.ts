import * as z from "zod";

export interface JsonSchema {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
}

export interface PiToolMeta {
  description: string;
  parameters: JsonSchema;
}

export const PI_TOOL_METADATA: Record<string, PiToolMeta> = {
  read: {
    description:
      "Read the contents of a file. Supports text files and images (jpg, png, gif, webp, bmp). Images are sent as attachments. For text files, output is truncated to 2000 lines or 50KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete.",
    parameters: {
      type: "object",
      required: ["path"],
      properties: {
        path: {
          type: "string",
          description: "Path to the file to read (relative or absolute)",
        },
        offset: {
          type: "number",
          description: "Line number to start reading from (1-indexed)",
        },
        limit: {
          type: "number",
          description: "Maximum number of lines to read",
        },
      },
    },
  },
  bash: {
    description:
      "Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.",
    parameters: {
      type: "object",
      required: ["command"],
      properties: {
        command: {
          type: "string",
          description: "Shell command to execute",
        },
        timeout: {
          type: "number",
          description: "Timeout in seconds (optional, no default timeout)",
        },
      },
    },
  },
  edit: {
    description:
      "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
    parameters: {
      type: "object",
      required: ["path", "edits"],
      properties: {
        path: {
          type: "string",
          description: "Path to the file to edit (relative or absolute)",
        },
        edits: {
          type: "array",
          items: {
            type: "object",
            required: ["oldText", "newText"],
            properties: {
              oldText: {
                type: "string",
                description:
                  "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
              },
              newText: {
                type: "string",
                description: "Replacement text for this targeted edit.",
              },
            },
          },
          description:
            "One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
        },
      },
    },
  },
  write: {
    description:
      "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
    parameters: {
      type: "object",
      required: ["path", "content"],
      properties: {
        path: {
          type: "string",
          description: "Path to the file to write (relative or absolute)",
        },
        content: {
          type: "string",
          description: "Content to write to the file",
        },
      },
    },
  },
};

export function getPiToolMeta(name: string): PiToolMeta {
  const meta = PI_TOOL_METADATA[name];
  if (!meta) throw new Error(`Unknown tool: ${name}`);
  return meta;
}

export function jsonSchemaToZod(schema: JsonSchema, makeOptional: boolean): z.ZodTypeAny {
  let base: z.ZodTypeAny;
  const t = schema.type ?? "string";
  if (t === "string") {
    base = z.string();
  } else if (t === "number") {
    base = z.number();
  } else if (t === "integer") {
    base = z.number().int();
  } else if (t === "boolean") {
    base = z.boolean();
  } else if (t === "array") {
    base = z.array(jsonSchemaToZod(schema.items ?? {}, false));
  } else if (t === "object") {
    const props = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, prop] of Object.entries(props)) {
      shape[key] = jsonSchemaToZod(prop, !required.has(key));
    }
    base = z.looseObject(shape);
  } else {
    base = z.unknown();
  }
  if (schema.description) base = base.describe(schema.description);
  if (makeOptional) base = base.optional();
  return base;
}

export function buildToolInputSchema(name: string) {
  const meta = getPiToolMeta(name);
  const props = meta.parameters.properties ?? {};
  const shape: Record<string, z.ZodTypeAny> = {
    device: z.string().min(1).describe("Device id to run the tool on"),
  };
  for (const [key, prop] of Object.entries(props)) {
    shape[key] = jsonSchemaToZod(prop, true);
  }
  return z.looseObject(shape);
}
