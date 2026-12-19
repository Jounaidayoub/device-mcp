export const GATEWAY_INSTRUCTIONS = [
  "device-mcp exposes your devices and their tools through the `codemode` tool, which runs plain JavaScript in a confined runtime where all external access goes through `tools`.",
  "",
  "- Start with `await tools.list_devices()` to see device namespaces and online status.",
  "- Discover tools inside codemode with `search(query)` or `search({ namespace })`. Never guess tool names; if the catalog is partial, use search.",
  "- If a device's namespace exposes `mcp_instructions`, call it inside codemode as `await tools.<namespace>.mcp_instructions({})` to list its local MCP servers, or `await tools.<namespace>.mcp_instructions({ server })` to read one server's instructions.",
  "- Tool output may be truncated or spilled. Prefer an explicit `return`, and run independent calls concurrently with `await Promise.allSettled(...)`.",
].join("\n");

export const CODE_MODE_USAGE_HINT =
  "Usage: start with `await tools.list_devices()`, discover tools with `search(query)` or `search({ namespace })` (use search when the catalog is partial; never guess tool names), and call optional `tools.<namespace>.mcp_instructions({})`.";
