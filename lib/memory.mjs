import {cleanRoot, pathMapping} from './paths.mjs';

// Read explicit client instructions, never infer a Claude config path from cwd.
export function memoryDirectories(body) {
  const roots=[];
  function text(value) {
    if (typeof value!=='string') return;
    const re=/You have a persistent file-based memory at[\t ]+`([^`\r\n]+)`/g;
    let match;
    while ((match=re.exec(value))!==null) {
      const root=cleanRoot(match[1]);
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
export function memoryMapping(source, virtual) {return pathMapping(source,virtual);}
