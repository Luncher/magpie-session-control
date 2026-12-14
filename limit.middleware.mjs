import {configuration, MARKER, MAX_AGE_MS} from "./lib/config.mjs";
import {hmacHex, equalSignature} from "./lib/signature.mjs";

export function onRequest(body, ctx) {
  const marker = body[MARKER];
  delete body[MARKER];
  let config;
  try { config = configuration(ctx.options); }
  catch {
    ctx.reject(503, "session_control: invalid plugin options; check dailyNewSessions, enabled, rejectMissingSession and any custom signingKey");
    return body;
  }
  if (!config.enabled) return body;
  let proof;
  try {
    if (!marker || typeof marker.payload !== "string" || marker.payload.length > 2048 ||
        /[^\x20-\x7e]/.test(marker.payload) || !equalSignature(marker.mac, hmacHex(config.signingKey, marker.payload))) {
      throw new Error("invalid proof");
    }
    proof = JSON.parse(marker.payload);
    const age = Date.now() - proof.issuedAt;
    if (proof.v !== 1 || !Number.isSafeInteger(proof.issuedAt) || age < -5000 || age > MAX_AGE_MS ||
        proof.limit !== config.dailyNewSessions || proof.timezone !== config.timezone ||
        !Number.isSafeInteger(proof.used) || proof.used < 0 || typeof proof.day !== "string") {
      throw new Error("stale proof");
    }
  } catch {
    ctx.reject(503, "session_control: request hook unavailable or admission proof invalid");
    return body;
  }
  switch (proof.code) {
    case "admitted": case "existing": return body;
    case "untracked":
      if (!config.rejectMissingSession) return body;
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
