export { mcpRouter } from "./router";
export {
  DeviceUnavailableError,
  loadUserDevices,
  resolveDevice,
} from "./devices";
export type {
  Device,
  LoadUserDevicesOptions,
  UserDevices,
} from "./devices";
export { buildTools, type ToolSpec } from "./tools";
export { CODE_MODE_USAGE_HINT, GATEWAY_INSTRUCTIONS } from "./guide";
export { serveMcp, type ServeMcpOptions } from "./serve";
export {
  createGatewaySkillsExtension,
  skillEntryUri,
  skillFileUri,
} from "./skillsProtocol";
