import { z } from "zod";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | JsonObject;

export type JsonObject = { [key: string]: JsonValue };

const jsonValueBaseSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValueBaseSchema),
    jsonObjectBaseSchema,
  ]),
);

const jsonObjectBaseSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  jsonValueBaseSchema,
);

function hasCycle(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;

  const active = new WeakSet<object>();
  const complete = new WeakSet<object>();
  const stack: Array<{ value: object; exit: boolean }> = [
    { value, exit: false },
  ];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if (current.exit) {
      active.delete(current.value);
      complete.add(current.value);
      continue;
    }
    if (complete.has(current.value)) continue;
    if (active.has(current.value)) return true;

    active.add(current.value);
    stack.push({ value: current.value, exit: true });
    if (Array.isArray(current.value)) {
      for (const child of current.value) {
        if (child !== null && typeof child === "object") {
          stack.push({ value: child, exit: false });
        }
      }
    } else {
      for (const key of Object.keys(current.value)) {
        const child = (current.value as Record<string, unknown>)[key];
        if (child !== null && typeof child === "object") {
          stack.push({ value: child, exit: false });
        }
      }
    }
  }

  return false;
}

export const jsonValueSchema: z.ZodType<JsonValue> =
  jsonValueBaseSchema.refine((value) => !hasCycle(value));

export const jsonObjectSchema: z.ZodType<JsonObject> =
  jsonObjectBaseSchema.refine((value) => !hasCycle(value));

export function isJsonObject(value: unknown): value is JsonObject {
  return jsonObjectSchema.safeParse(value).success;
}
