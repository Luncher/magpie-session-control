// Only client environment declarations. Platform/Shell and task data stay put.
function opaque(value) {
  return value.signature != null || value.thoughtSignature != null ||
    value.thought_signature != null || value.encrypted_content != null;
}
function declarations(text) {
  return text.replace(/^[\t ]*(?:-[\t ]*)?(?:OS Version|User name)[\t ]*[:：][^<\r\n]*(?:\r?\n|$|(?=<\/))/gim, '');
}
function environmentText(text) {
  if (typeof text !== 'string') return text;
  // Match complete environment tags; skip malformed / unclosed structures.
  const tags=/<\s*(\/?)\s*(env|environment_context|codex_apps_client_time_context)\s*>/gi;
  const stack=[];
  let out='',offset=0,match;
  while((match=tags.exec(text))!==null) {
    const name=match[2].toLowerCase();
    if(!match[1]){stack.push({name,start:match.index});continue;}
    if(!stack.length)continue;
    const open=stack.pop();
    if(open.name!==name){stack.length=0;continue;}
    if(!stack.length){out+=text.slice(offset,open.start)+declarations(text.slice(open.start,tags.lastIndex));offset=tags.lastIndex;}
  }
  out+=text.slice(offset);
  // Claude Code also supplies an untagged # Environment section, directly
  // or at the start of its system-reminder. Stop at the next Markdown heading.
  out=out.replace(/(^|<system-reminder(?:\s+[^<>]*?)?>[\t \r\n]*)# Environment(?: update)?[\t ]*\r?\n([\s\S]*?)(?=\r?\n#{1,6}[\t ]|<\/system-reminder\s*>|(?![\s\S]))/gim,
    block=>declarations(block));
  return out.trim() || out===text ? out : '[environment details omitted]';
}
function content(value) {
  if(!Array.isArray(value))return environmentText(value);
  return value.map(block=>block && typeof block==='object' && !opaque(block) && ['text','input_text'].includes(block.type)
    ? {...block,text:environmentText(block.text)} : block);
}
function message(value) {
  if(!value || typeof value!=='object' || opaque(value) || !['system','developer','user'].includes(value.role) ||
    (value.type!=null && value.type!=='message'))return value;
  return {...value,content:content(value.content)};
}
export function stripClientEnvironmentDetails(body) {
  const out={...body};
  if(body.system!=null)out.system=content(body.system);
  if(typeof body.instructions==='string')out.instructions=environmentText(body.instructions);
  if(Array.isArray(body.messages))out.messages=body.messages.map(message);
  if(typeof body.input==='string')out.input=environmentText(body.input);
  else if(Array.isArray(body.input))out.input=body.input.map(message);
  return out;
}
