// Minimal structured logger shared by all data apps.
export type LogLevel = "debug" | "info" | "warn" | "error";

function format(level: LogLevel, service: string, message: string): string {
  return JSON.stringify({ ts: new Date().toISOString(), level, service, message });
}

const LEVEL_PRIORITY: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(service: string, configuredLevel = "info"): Record<LogLevel, (message: string) => void> {
  const minLevel = configuredLevel in LEVEL_PRIORITY ? (LEVEL_PRIORITY as Record<string, number>)[configuredLevel] : LEVEL_PRIORITY.info;
  const emit = (level: LogLevel) => (message: string): void => {
    if (LEVEL_PRIORITY[level] < minLevel) return;
    if (level === "error") console.error(format(level, service, message));
    else console.log(format(level, service, message));
  };
  return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error") };
}
