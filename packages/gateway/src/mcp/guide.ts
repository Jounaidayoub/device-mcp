export const GATEWAY_INSTRUCTIONS = [
  "device-mcp exposes your devices, local MCP servers, and skills through `codemode` (plain JS; all external access goes through `tools`).",
  "",
  "- Start with `await tools.list_devices()` to see device namespaces, online status, and MCP/skill counts.",
  "- When a catalog is partial, find tools with `search(query)` or `search({ namespace })`. Never guess tool names.",
  "- If a device exposes `mcp_instructions`, call `await tools.<ns>.mcp_instructions({})` to list its local MCP servers or `{ server }` to read a guide.",
  "- If skills are listed, call `await tools.read_skill({ name })` before starting a matching task; use `tools.list_skills()` to browse all skills.",
].join("\n");

export const CODE_MODE_USAGE_HINT =
  "Start with `await tools.list_devices()` to inspect namespaces and counts.";
