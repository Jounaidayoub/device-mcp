import type { JsonObject, ToolDefinition } from "@device-mcp/core";

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function isIdentifier(segment: string): boolean {
  return IDENTIFIER.test(segment);
}

export function formatMemberAccess(base: string, segments: readonly string[]): string {
  return (
    base +
    segments
      .map((segment) =>
        isIdentifier(segment) ? `.${segment}` : `[${JSON.stringify(segment)}]`,
      )
      .join("")
  );
}

function formatPropertyKey(key: string): string {
  return isIdentifier(key) ? key : JSON.stringify(key);
}

function renderType(schema: unknown, depth: number): string {
  if (!schema || typeof schema !== "object") return "unknown";
  const record = schema as Record<string, unknown>;
  if (Array.isArray(record.enum) && record.enum.length > 0) {
    return record.enum.map((item) => JSON.stringify(item)).join(" | ");
  }
  if ("const" in record) {
    return JSON.stringify(record.const);
  }
  if (Array.isArray(record.anyOf) && record.anyOf.length > 0) {
    return record.anyOf.map((entry) => renderType(entry, depth + 1)).join(" | ");
  }
  if (Array.isArray(record.oneOf) && record.oneOf.length > 0) {
    return record.oneOf.map((entry) => renderType(entry, depth + 1)).join(" | ");
  }
  if (Array.isArray(record.type)) {
    return record.type.map((entry) => renderType({ type: entry }, depth + 1)).join(" | ");
  }
  switch (record.type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array": {
      if (depth >= 2) return "unknown[]";
      const itemType = renderType(record.items, depth + 1);
      return itemType.includes(" | ") ? `(${itemType})[]` : `${itemType}[]`;
    }
    case "object": {
      if (depth >= 2) return "Record<string, unknown>";
      const properties = record.properties;
      if (!properties || typeof properties !== "object") {
        return "Record<string, unknown>";
      }
      const entries = Object.entries(properties as Record<string, unknown>);
      if (entries.length === 0) return "{}";
      const required = new Set(
        Array.isArray(record.required)
          ? record.required.filter((item): item is string => typeof item === "string")
          : [],
      );
      const rendered = entries.map(([key, value]) => {
        const optional = required.has(key) ? "" : "?";
        return `${formatPropertyKey(key)}${optional}: ${renderType(value, depth + 1)}`;
      });
      return `{ ${rendered.join(", ")} }`;
    }
    default: {
      if (record.properties && typeof record.properties === "object") {
        return renderType({ ...record, type: "object" }, depth);
      }
      return "unknown";
    }
  }
}

export function extractParameterNames(inputSchema: JsonObject): string[] {
  const properties = inputSchema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return [];
  }
  return Object.keys(properties);
}

export function renderToolParams(inputSchema: JsonObject): string {
  const properties = inputSchema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return "()";
  }
  const entries = Object.entries(properties);
  if (entries.length === 0) {
    return "()";
  }
  const required = new Set(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  const parts = entries.map(([key, value]) => {
    const optional = required.has(key) ? "" : "?";
    return `${formatPropertyKey(key)}${optional}: ${renderType(value, 1)}`;
  });
  const suffix = required.size === 0 ? "?" : "";
  return `(args${suffix}: { ${parts.join(", ")} })`;
}

export function renderToolSignature(
  expression: string,
  tool: ToolDefinition,
): string {
  return `${expression}${renderToolParams(tool.inputSchema)}: Promise<unknown>`;
}
