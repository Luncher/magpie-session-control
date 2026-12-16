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
export function withMemoryMapping(project, memory) {
  return project && memory ? {...project,additional:[memory]} : project || memory;
}
export function memoryMapping(source, virtual) {return pathMapping(source,virtual);}
