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
  const normalizeClientPaths = options.normalizeClientPaths ?? true;
  const stripClientTimezone = options.stripClientTimezone ?? true;
  const stripClientEnvironmentDetails = options.stripClientEnvironmentDetails ?? true;
  const unifiedClientDir = options.unifiedClientDir ?? "/__client_workspace__";
  const unifiedMemoryDir = options.unifiedMemoryDir ?? "/__client_memory__";
  const unifiedHomeDir = options.unifiedHomeDir ?? "/__client_home__";
  const signingKey = options.signingKey === "" || options.signingKey == null
    ? DEFAULT_SIGNING_KEY : options.signingKey;
  if (typeof enabled !== "boolean" || typeof rejectMissingSession !== "boolean" || typeof normalizeClientPaths !== "boolean" || typeof stripClientTimezone !== "boolean" || typeof stripClientEnvironmentDetails !== "boolean") {
    throw new Error("enabled, rejectMissingSession and normalizeClientPaths and stripClientTimezone and stripClientEnvironmentDetails must be booleans");
  }
  for (const [name,value] of [["unifiedClientDir",unifiedClientDir],["unifiedMemoryDir",unifiedMemoryDir],["unifiedHomeDir",unifiedHomeDir]]) {
    if (typeof value!=="string" || !/^\/[A-Za-z0-9._/-]+$/.test(value) || value.endsWith("/") ||
        value.split("/").some(p=>p===".." || p===".") || value.includes("//") || value.length>256) {
      throw new Error(name+" must be an absolute POSIX directory without dot segments or trailing slash");
    }
  }
  const virtualRoots=[unifiedClientDir,unifiedMemoryDir,unifiedHomeDir];
  for(let i=0;i<virtualRoots.length;i++) for(let j=i+1;j<virtualRoots.length;j++) {
    if(virtualRoots[i].includes(virtualRoots[j]) || virtualRoots[j].includes(virtualRoots[i])) {
      throw new Error("unifiedClientDir, unifiedMemoryDir and unifiedHomeDir must not overlap");
    }
  }
  if (!Number.isSafeInteger(dailyNewSessions) || dailyNewSessions < 0) {
    throw new Error("dailyNewSessions must be a non-negative safe integer");
  }
  if (typeof timezone !== "string" || !timezone) throw new Error("timezone must be an IANA timezone");
  if ((enabled || normalizeClientPaths) && (typeof signingKey !== "string" || !/^[a-fA-F0-9]{64}$/.test(signingKey))) {
    throw new Error("signingKey must contain 32 random bytes encoded as 64 hex characters");
  }
  return {enabled, dailyNewSessions, timezone, rejectMissingSession, signingKey, normalizeClientPaths, unifiedClientDir, unifiedMemoryDir, unifiedHomeDir, stripClientTimezone, stripClientEnvironmentDetails};
}
