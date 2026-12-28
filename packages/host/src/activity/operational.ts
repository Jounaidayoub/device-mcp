import type {
  HostActivityLevel,
  OperationalActivity,
  OperationalConsumer,
} from "./events.js";

export function consoleOperationalLogger(
  level: HostActivityLevel,
): OperationalConsumer {
  return (event: OperationalActivity) => {
    if (level === "off") return;
    const failed = event.outcome !== undefined && event.outcome !== "succeeded";
    if (failed) {
      console.warn("host activity", event);
      return;
    }
    if (
      level === "debug" ||
      (level === "info" && !event.type.endsWith(".started"))
    ) {
      console.info("host activity", event);
    }
  };
}
