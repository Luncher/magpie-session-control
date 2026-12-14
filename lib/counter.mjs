// One instance in the Bun host. No awaits between checking and reserving.
export function createCounter() {
  const admitted = new Set();
  const days = new Map();
  const formatters = new Map();
  return function decide(ctx, config, now) {
    let formatter = formatters.get(config.timezone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: config.timezone, year: "numeric", month: "2-digit", day: "2-digit",
      });
      formatters.set(config.timezone, formatter);
    }
    const parts = formatter.formatToParts(new Date(now));
    const part = name => parts.find(p => p.type === name).value;
    const day = `${part("year")}-${part("month")}-${part("day")}`;
    const bucket = `${config.timezone}/${day}`;
    const used = days.get(bucket) ?? 0;
    const session = typeof ctx.session === "string" ? ctx.session : "";
    const result = code => ({code, day, timezone: config.timezone, used, limit: config.dailyNewSessions});
    if (!session) return result(config.rejectMissingSession ? "missing_session" : "untracked");
    // Keep the existing session ID unchanged; isolate key and agent namespaces.
    const identity = JSON.stringify([ctx.key?.id ?? "", ctx.agent ?? "", session]);
    if (admitted.has(identity)) return result("existing");
    if (used >= config.dailyNewSessions) return result("quota_exceeded");
    admitted.add(identity);
    days.set(bucket, used + 1);
    return {...result("admitted"), used: used + 1};
  };
}
