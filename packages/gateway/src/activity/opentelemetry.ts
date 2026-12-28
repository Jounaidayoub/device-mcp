import type { OperationalConsumer } from "./events";

type Attributes = Readonly<Record<string, string>>;

interface ActivityMeter {
  createCounter(name: string): {
    add(value: number, attributes?: Attributes): void;
  };
  createHistogram(name: string, options: { unit: string }): {
    record(value: number, attributes?: Attributes): void;
  };
}

export function openTelemetryActivity(meter: ActivityMeter): OperationalConsumer {
  const events = meter.createCounter("device_mcp.gateway.activity.events");
  const duration = meter.createHistogram("device_mcp.gateway.activity.duration", {
    unit: "ms",
  });
  return (event) => {
    const attributes: Record<string, string> = { "activity.type": event.type };
    if (event.outcome) attributes["activity.outcome"] = event.outcome;
    events.add(1, attributes);
    if (event.durationMs !== undefined) duration.record(event.durationMs, attributes);
  };
}
