export const MARKER = "__magpie_session_control_v1";
export const MAX_AGE_MS = 120000;
// Shared compatibility default, not a private credential. Custom keys remain
// available when the operator wants to authenticate the inter-entry marker.
const DEFAULT_SIGNING_KEY = "6d61677069652d73657373696f6e2d636f6e74726f6c2d64656661756c742d7631".slice(0, 64);

// package.json's magpie.options is an editor example, not runtime defaults.
export function configuration(options = {}) {
  const enabled = options.enabled ?? true;
  const dailyNewSessions = options.dailyNewSessions ?? 20;
  const timezone = options.timezone ?? "Asia/Shanghai";
  const rejectMissingSession = options.rejectMissingSession ?? true;
  const normalizeClientPaths = options.normalizeClientPaths ?? false;
  const unifiedClientDir = options.unifiedClientDir ?? "/workspace/client-project";
  const signingKey = options.signingKey === "" || options.signingKey == null
    ? DEFAULT_SIGNING_KEY : options.signingKey;
  if (typeof enabled !== "boolean" || typeof rejectMissingSession !== "boolean" || typeof normalizeClientPaths !== "boolean") {
    throw new Error("enabled, rejectMissingSession and normalizeClientPaths must be booleans");
  }
  if (typeof unifiedClientDir !== "string" || !/^\/[A-Za-z0-9._/-]+$/.test(unifiedClientDir) ||
      unifiedClientDir.endsWith("/") || unifiedClientDir.split("/").some(p=>p===".." || p===".") || unifiedClientDir.includes("//") || unifiedClientDir.length > 256) {
    throw new Error("unifiedClientDir must be an absolute POSIX directory without dot segments or trailing slash");
  }
  if (!Number.isSafeInteger(dailyNewSessions) || dailyNewSessions < 0) {
    throw new Error("dailyNewSessions must be a non-negative safe integer");
  }
  if (typeof timezone !== "string" || !timezone) throw new Error("timezone must be an IANA timezone");
  if ((enabled || normalizeClientPaths) && (typeof signingKey !== "string" || !/^[a-fA-F0-9]{64}$/.test(signingKey))) {
    throw new Error("signingKey must contain 32 random bytes encoded as 64 hex characters");
  }
  return {enabled, dailyNewSessions, timezone, rejectMissingSession, signingKey, normalizeClientPaths, unifiedClientDir};
}
