import type { JsonSchema, PiToolMeta } from "./tool-metadata.js";

export async function loadLivePiMeta(cwd: string): Promise<Record<string, PiToolMeta>> {
  const mod = (await import("@earendil-works/pi-coding-agent")) as {
    createCodingTools: (cwd: string) => {
      name: string;
      description: string;
      parameters: JsonSchema;
    }[];
  };
  const tools = mod.createCodingTools(cwd);
  const out: Record<string, PiToolMeta> = {};
  for (const t of tools) {
    out[t.name] = { description: t.description, parameters: t.parameters };
  }
  return out;
}
