export const GATEWAY_INSTRUCTIONS = [
  "device-mcp exposes your devices and their tools through the `codemode` tool, which runs plain JavaScript in a confined runtime where all external access goes through `tools`.",
  "",
  "- Start with `await tools.list_devices()` to see device namespaces and online status.",
  "- Discover tools inside codemode with `search(query)` or `search({ namespace })`. Never guess tool names; if the catalog is partial, use search.",
  "- If a device exposes `mcp_instructions`, call `mcp_instructions({})` to list its local MCP servers, or `mcp_instructions({ server })` to read one server's instructions.",
  "- Tool output may be truncated or spilled; always use an explicit `return`, and run independent calls concurrently with `Promise.allSettled`.",
].join("\n");

export const CODE_MODE_USAGE_HINT =
  "How to use: call `await tools.list_devices()` for device namespaces and online status; discover tools inside codemode with `search(query)` or `search({ namespace })` (never guess tool names; when the catalog is partial, use search); if a device exposes `mcp_instructions`, call `mcp_instructions({})` to list local MCP servers or `{ server }` to read one server's instructions. Output may be truncated or spilled.";
