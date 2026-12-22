import {createHmac, randomUUID} from "node:crypto";
import {configuration, MARKER} from "./lib/config.mjs";
import {createCounter} from "./lib/counter.mjs";
import {lstatSync} from "node:fs";
import {pathMapping, evidencedRoot} from "./lib/paths.mjs";
import {memoryDirectories, memoryMapping, withMemoryMapping, homeFromMemory, safeguardHomes, sameHome} from "./lib/memory.mjs";

// Factory permits deterministic clock tests; Magpie uses the single export below.
export function createHook(now = Date.now) {
  const decide = createCounter();
  const directories = new Map();
  const memories = new Map();
  const homes = new Map();
  return function onRequest(body, ctx) {
    delete body[MARKER]; // Always replace anything supplied by a client.
    let config;
    try { config = configuration(ctx.options); }
    catch { return body; } // Middleware reports a configuration error (503).
    if (!config.enabled && !config.normalizeClientPaths) return body;
    const issuedAt = now();
    let mapping=null, project=null, memory=null, home=null, savedHome=null, homeConflict=false, pathError="";
    let identity="";
    if (config.normalizeClientPaths) {
      if (!["anthropic","chat","responses"].includes(ctx.protocol)) pathError="unsupported_protocol";
      try { lstatSync(config.unifiedClientDir); pathError="virtual_directory_exists"; }
      catch (error) { if (error.code!=="ENOENT" && error.code!=="ENOTDIR") pathError="virtual_directory_unchecked"; }
      identity=typeof ctx.session==="string" && ctx.session ? JSON.stringify([ctx.key?.id ?? "",ctx.agent ?? "",ctx.session]) : "";
      const priorProject=identity ? directories.get(identity) : null;
      const priorMemory=identity ? memories.get(identity) : null;
      const priorHome=identity ? homes.get(identity) : null;
      const virtualRoots=[config.unifiedClientDir,config.unifiedMemoryDir,config.unifiedHomeDir];
      const evidence=[ctx.cwd,priorProject?.source,priorMemory?.source,priorHome?.source,...memoryDirectories(body),...safeguardHomes(body,virtualRoots)];
      const previous=priorProject ? pathMapping(evidencedRoot(priorProject.source,evidence),config.unifiedClientDir) : null;
      const source=evidencedRoot(ctx.cwd,evidence);
      const compare=previous?.windows ? source.toLowerCase() : source;
      const prior=previous?.windows ? previous.source.toLowerCase() : previous?.source;
      if (previous && source && compare!==prior && !compare.startsWith(prior+"/")) pathError="session_directory_changed";
      project=previous ?? pathMapping(source,config.unifiedClientDir);
      const roots=memoryDirectories(body,evidence);
      if (roots.length>1) pathError="session_memory_changed";
      const root=roots[0];
      const keptMemory=priorMemory ? memoryMapping(evidencedRoot(priorMemory.source,evidence),config.unifiedMemoryDir) : null;
      if (keptMemory && root && !sameHome(keptMemory.source,root)) pathError="session_memory_changed";
      memory=keptMemory ?? memoryMapping(root,config.unifiedMemoryDir);
      const keptHome=priorHome ? pathMapping(evidencedRoot(priorHome.source,evidence),config.unifiedHomeDir) : null;
      const memoryHome=memory ? homeFromMemory(memory.source) : '';
      const explicitHomes=safeguardHomes(body,virtualRoots,evidence);
      const preferred=keptHome?.source || memoryHome;
      homeConflict=explicitHomes.length>1 || !!(preferred && explicitHomes.some(h=>!sameHome(preferred,h))) || !!(keptHome && memoryHome && !sameHome(keptHome.source,memoryHome));
      // Never change an admitted session's HOME. Conflicting new sources
      // do not create a mapping, reject the request or borrow another session.
      savedHome=keptHome ?? (!homeConflict ? pathMapping(memoryHome || explicitHomes[0],config.unifiedHomeDir) : null);
      home=savedHome;
      // Equal roots have one canonical alias; retain HOME's source in state
      // even when project/memory owns its replacement for this request.
      if(home && [project,memory].some(m=>m && sameHome(home.source,m.source))) home=null;
      if(home) {
        try {lstatSync(config.unifiedHomeDir);pathError="virtual_home_exists";}
        catch(error) {if(error.code!=="ENOENT" && error.code!=="ENOTDIR") pathError="virtual_directory_unchecked";}
      }
      if (memory) {
        try {lstatSync(config.unifiedMemoryDir);pathError="virtual_memory_exists";}
        catch(error) {if(error.code!=="ENOENT" && error.code!=="ENOTDIR") pathError="virtual_directory_unchecked";}
      }
      if (memory || home) {
        const maps=[project,memory,home].filter(Boolean);
        // Actual roots must not contain a virtual root: that would make a
        // generated client path ambiguous on a later history round trip.
        for(const m of maps) for(const v of [config.unifiedClientDir,config.unifiedMemoryDir,config.unifiedHomeDir]) {
          const source=m.windows ? m.source.toLowerCase() : m.source;
          if(source===v || source.startsWith(v+"/")) pathError="ambiguous_path_mapping";
        }
        if(project && memory && sameHome(project.source,memory.source)) pathError="ambiguous_path_mapping";
      }
      mapping=withMemoryMapping(project,memory,home);
    }
    let decision;
    try { decision = config.enabled && !pathError ? decide(ctx, config, issuedAt) : {code:"disabled",day:"",timezone:config.timezone,used:0,limit:config.dailyNewSessions}; }
    catch { return body; } // Invalid timezone, clock, etc.: no admission proof.
    if (identity && !pathError && ["admitted","existing","disabled"].includes(decision.code)) {
      if(project) directories.set(identity,project);
      if(memory) memories.set(identity,memory);
      if(savedHome) homes.set(identity,savedHome);
    }
    // ASCII escapes keep the portable HMAC byte-compatible for Unicode roots.
    const payload = JSON.stringify({v:1, issuedAt, nonce:randomUUID(), ...decision, normalizeClientPaths:config.normalizeClientPaths,
      unifiedClientDir:config.unifiedClientDir,unifiedMemoryDir:config.unifiedMemoryDir,unifiedHomeDir:config.unifiedHomeDir,mapping,pathError,homeConflict}).replace(/[\u007f-\uffff]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
    const mac = createHmac("sha256", Buffer.from(config.signingKey, "hex")).update(payload).digest("hex");
    body[MARKER] = {payload, mac};
    return body;
  };
}
export const onRequest = createHook();
