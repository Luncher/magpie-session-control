import {cleanRoot, pathMapping, evidencedRoot} from './paths.mjs';

// Read explicit client instructions, never infer a Claude config path from cwd.
export function memoryDirectories(body, evidence=[]) {
  const roots=[];
  function text(value) {
    if (typeof value!=='string') return;
    const re=/You have a persistent file-based memory at[\t ]+`([^`\r\n]+)`/g;
    let match;
    while ((match=re.exec(value))!==null) {
      const root=evidencedRoot(match[1],evidence);
      if (!root) continue;
      if (!roots.some(r=>r===root || (/^[A-Za-z]:\//.test(root) && r.toLowerCase()===root.toLowerCase()))) roots.push(root);
    }
  }
  function content(value) {
    if (typeof value==='string') {text(value);return;}
    if (!Array.isArray(value)) return;
    for (const p of value) if (p && !opaque(p) && ['text','input_text'].includes(p.type)) text(p.text);
  }
  function opaque(value) {
    return value.signature!=null || value.thoughtSignature!=null || value.thought_signature!=null || value.encrypted_content!=null;
  }
  function messages(values) {
    if (!Array.isArray(values)) return;
    for(const m of values) if(m && !opaque(m) && ['system','developer','user'].includes(m.role) && (m.type==null || m.type==='message')) content(m.content);
  }
  content(body.system);text(body.instructions);messages(body.messages);
  if(typeof body.input==='string') text(body.input); else messages(body.input);
  return roots;
}
export function withMemoryMapping(project, memory, home=null) {
  const maps=[project,memory,home].filter(Boolean);
  return maps.length ? {...maps[0],...(maps.length>1 ? {additional:maps.slice(1)} : {})} : null;
}
// Use the prefix before the first complete .claude segment in the original
// memory declaration (or saved mapping), never cwd or arbitrary user prose.
export function homeFromMemory(memory) {
  const source=cleanRoot(memory);
  if (!source) return "";
  const windows=/^[A-Za-z]:\//.test(source);
  const match=(windows ? /\/\.claude(?:\/|$)/i : /\/\.claude(?:\/|$)/).exec(source);
  if (!match) return "";
  const home=cleanRoot(source.slice(0,match.index));
  if (!home || home.split("/").some(segment=>segment==='.' || segment==='..')) return "";
  return home;
}
// Only the current, top-level safety context is a HOME source. Historical
// context and similarly named properties in messages/tool inputs are data.
export function safeguardHomes(body, virtualRoots=[], evidence=[]) {
  const roots=[];
  if (!Array.isArray(body.safeguards)) return roots;
  for (const guard of body.safeguards) {
    const raw=guard?.classifier_context?.home_dir;
    if (typeof raw!=='string' || /[\x00-\x1f\x7f]/.test(raw)) continue;
    const source=evidencedRoot(raw,evidence);
    if (!source || source.startsWith('//') || source.split('/').some(p=>p==='.' || p==='..')) continue;
    const windows=/^[A-Za-z]:\//.test(source);
    const comparable=windows ? source.toLowerCase() : source;
    if (virtualRoots.some(v=>comparable===(windows ? v.toLowerCase() : v) || comparable.startsWith((windows ? v.toLowerCase() : v)+'/'))) continue;
    if (!roots.some(r=>sameHome(r,source))) roots.push(source);
  }
  return roots;
}
export function sameHome(a,b) {
  return /^[A-Za-z]:\//.test(a) && /^[A-Za-z]:\//.test(b) ? a.toLowerCase()===b.toLowerCase() : a===b;
}
export function memoryMapping(source, virtual) {return pathMapping(source,virtual);}
