import {createHmac, randomUUID} from "node:crypto";
import {configuration, MARKER} from "./lib/config.mjs";
import {createCounter} from "./lib/counter.mjs";

// Factory permits deterministic clock tests; Magpie uses the single export below.
export function createHook(now = Date.now) {
  const decide = createCounter();
  return function onRequest(body, ctx) {
    delete body[MARKER]; // Always replace anything supplied by a client.
    let config;
    try { config = configuration(ctx.options); }
    catch { return body; } // Middleware reports a configuration error (503).
    if (!config.enabled) return body;
    const issuedAt = now();
    let decision;
    try { decision = decide(ctx, config, issuedAt); }
    catch { return body; } // Invalid timezone, clock, etc.: no admission proof.
    const payload = JSON.stringify({v:1, issuedAt, nonce:randomUUID(), ...decision});
    const mac = createHmac("sha256", Buffer.from(config.signingKey, "hex")).update(payload).digest("hex");
    body[MARKER] = {payload, mac};
    return body;
  };
}
export const onRequest = createHook();
