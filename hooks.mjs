import {createHmac, randomUUID} from "node:crypto";
import {configuration, MARKER} from "./lib/config.mjs";
import {createCounter} from "./lib/counter.mjs";
import {lstatSync} from "node:fs";
import {pathMapping, cleanRoot} from "./lib/paths.mjs";

// Factory permits deterministic clock tests; Magpie uses the single export below.
export function createHook(now = Date.now) {
  const decide = createCounter();
  const directories = new Map();
  return function onRequest(body, ctx) {
    delete body[MARKER]; // Always replace anything supplied by a client.
    let config;
    try { config = configuration(ctx.options); }
    catch { return body; } // Middleware reports a configuration error (503).
    if (!config.enabled && !config.normalizeClientPaths) return body;
    const issuedAt = now();
    let mapping=null, pathError="";
    let identity="";
    if (config.normalizeClientPaths) {
      if (!["anthropic","chat","responses"].includes(ctx.protocol)) pathError="unsupported_protocol";
      try { lstatSync(config.unifiedClientDir); pathError="virtual_directory_exists"; }
      catch (error) { if (error.code!=="ENOENT" && error.code!=="ENOTDIR") pathError="virtual_directory_unchecked"; }
      identity=typeof ctx.session==="string" && ctx.session ? JSON.stringify([ctx.key?.id ?? "",ctx.agent ?? "",ctx.session]) : "";
      const previous=identity ? directories.get(identity) : null;
      const source=cleanRoot(ctx.cwd);
      const compare=previous?.windows ? source.toLowerCase() : source;
      const prior=previous?.windows ? previous.source.toLowerCase() : previous?.source;
      if (previous && source && compare!==prior && !compare.startsWith(prior+"/")) pathError="session_directory_changed";
      mapping=previous ? {...previous,virtual:config.unifiedClientDir} : pathMapping(ctx.cwd,config.unifiedClientDir);
    }
    let decision;
    try { decision = config.enabled && !pathError ? decide(ctx, config, issuedAt) : {code:"disabled",day:"",timezone:config.timezone,used:0,limit:config.dailyNewSessions}; }
    catch { return body; } // Invalid timezone, clock, etc.: no admission proof.
    if (mapping && identity && !pathError && ["admitted","existing","disabled"].includes(decision.code)) directories.set(identity,mapping);
    // ASCII escapes keep the portable HMAC byte-compatible for Unicode roots.
    const payload = JSON.stringify({v:1, issuedAt, nonce:randomUUID(), ...decision, normalizeClientPaths:config.normalizeClientPaths,
      unifiedClientDir:config.unifiedClientDir,mapping,pathError}).replace(/[\u007f-\uffff]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
    const mac = createHmac("sha256", Buffer.from(config.signingKey, "hex")).update(payload).digest("hex");
    body[MARKER] = {payload, mac};
    return body;
  };
}
export const onRequest = createHook();
