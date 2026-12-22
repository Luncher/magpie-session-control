import {configuration, MARKER, MAX_AGE_MS} from "./lib/config.mjs";
import {hmacHex, equalSignature} from "./lib/signature.mjs";
import {translateValue, restoreResponse, restoreEvent} from "./lib/paths.mjs";
import {stripClientTimezone} from "./lib/timezone.mjs";
import {stripClientEnvironmentDetails} from "./lib/environment.mjs";

export function onRequest(body, ctx) {
  const marker = body[MARKER];
  delete body[MARKER];
  let config;
  try { config = configuration(ctx.options); }
  catch {
    ctx.reject(503, "session_control: invalid plugin options; check dailyNewSessions, enabled, rejectMissingSession and any custom signingKey");
    return body;
  }
  if (config.stripClientEnvironmentDetails) body=stripClientEnvironmentDetails(body);
  if (config.stripClientTimezone) body=stripClientTimezone(body);
  ctx.state.pathMapping=null;
  ctx.state.homeConflict=false;
  if (!config.enabled && !config.normalizeClientPaths) return body;
  let proof;
  try {
    if (!marker || typeof marker.payload !== "string" || marker.payload.length > 32768 ||
        /[^\x20-\x7e]/.test(marker.payload) || !equalSignature(marker.mac, hmacHex(config.signingKey, marker.payload))) {
      throw new Error("invalid proof");
    }
    proof = JSON.parse(marker.payload);
    const age = Date.now() - proof.issuedAt;
    if (proof.v !== 1 || !Number.isSafeInteger(proof.issuedAt) || age < -5000 || age > MAX_AGE_MS ||
        proof.limit !== config.dailyNewSessions || proof.timezone !== config.timezone ||
        !Number.isSafeInteger(proof.used) || proof.used < 0 || typeof proof.day !== "string" ||
        proof.normalizeClientPaths!==config.normalizeClientPaths || proof.unifiedClientDir!==config.unifiedClientDir || proof.unifiedMemoryDir!==config.unifiedMemoryDir || proof.unifiedHomeDir!==config.unifiedHomeDir) {
      throw new Error("stale proof");
    }
  } catch {
    ctx.reject(503, "session_control: request hook unavailable or admission proof invalid");
    return body;
  }
  if (proof.pathError) {
    const errors={
      unsupported_protocol:[400,"path normalization supports Messages, Chat Completions and Responses only"],
      virtual_directory_exists:[503,"unifiedClientDir exists on the gateway; choose a nonexistent directory"],
      virtual_directory_unchecked:[503,"cannot verify that unifiedClientDir is nonexistent"],
      virtual_home_exists:[503,"unifiedHomeDir exists on the gateway; choose a nonexistent directory"],
      virtual_memory_exists:[503,"unifiedMemoryDir exists on the gateway; choose a nonexistent directory"],
      session_memory_changed:[409,"session memory directory changed or is ambiguous; use a new session ID"],
      ambiguous_path_mapping:[409,"client and virtual path mappings are ambiguous"],
      session_directory_changed:[409,"session working directory moved outside its original root; use a new session ID"],
    };
    const error=errors[proof.pathError] ?? [503,"invalid path normalization result"];
    ctx.reject(error[0],"session_control: "+error[1]);
    return body;
  }
  function accepted() {
    ctx.state.homeConflict=proof.homeConflict===true;
    ctx.state.pathMapping=config.normalizeClientPaths ? proof.mapping : null;
    return ctx.state.pathMapping ? translateValue(body,ctx.state.pathMapping) : body;
  }
  switch (proof.code) {
    case "disabled":
      if (!config.enabled) return accepted();
      break;
    case "admitted": case "existing": return accepted();
    case "untracked":
      if (!config.rejectMissingSession) return accepted();
      break;
    case "missing_session":
      if (config.rejectMissingSession) {
        ctx.reject(400, "session_control: missing Magpie session ID (ctx.session)");
        return body;
      }
      break;
    case "quota_exceeded":
      ctx.reject(429, `session_control: daily new-session limit reached (${proof.used}/${proof.limit}; ${proof.day} ${proof.timezone}); existing sessions remain available`);
      return body;
  }
  ctx.reject(503, "session_control: inconsistent admission proof");
  return body;
}

// Reply restoration covers ordinary text as well as client tool arguments.
export function onResponse(body,ctx) { return restoreResponse(body,ctx.state.pathMapping); }
export function onEvent(event,ctx) { return restoreEvent(event,ctx.state); }
