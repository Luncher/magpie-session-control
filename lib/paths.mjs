// Pure JS: shared with the gateway's moejs runtime. Never traverse opaque or
// vendor-signed blocks; changing those invalidates thinking signatures.
function sealed(value) {
  return value.type === "thinking" || value.type === "redacted_thinking" ||
    value.signature != null || value.thoughtSignature != null || value.thought_signature != null ||
    value.encrypted_content != null;
}
const protectedKeys = ["id","name","model","type","role","signature","thoughtSignature","thought_signature","encrypted_content","data","url","mime_type","media_type"];

export function cleanRoot(root) {
  if (typeof root !== "string" || root.length > 4096 || /[\r\n\0]/.test(root)) return "";
  let value = root.trim().replace(/\\/g,"/").replace(/\/+$/,"");
  if (/^[A-Za-z]:\//.test(value)) value=value.replace(/\/+/g,"/");
  if (!value || value === "/" || /^[A-Za-z]:$/.test(value) || !(/^[A-Za-z]:\//.test(value) || value.startsWith("/"))) return "";
  return value;
}

export function pathMapping(root, virtual) {
  const source = cleanRoot(root);
  return source ? {source, virtual, windows:/^[A-Za-z]:\//.test(source)} : null;
}

function boundary(c) { return c == null || /[\s/\\'"`<>()[\]{},;:!?=。，、；：！？（）【】《》〈〉「」『』“”‘’]/.test(c); }
// Sentence periods are prose delimiters, but .git/.backup remain filenames.
function rightBoundary(text,end,prose=false) {
  if (boundary(text[end])) return true;
  return prose && text[end]==="." && (end+1===text.length ||
    /[\s'"`<>()[\]{},;:!?=。，、；：！？（）【】《》〈〉「」『』“”‘’]/.test(text[end+1]));
}
function replacePath(text, from, to, windows, prose=false) {
  let out="", offset=0;
  const haystack=windows ? text.toLowerCase() : text;
  const needle=windows ? from.toLowerCase() : from;
  while (offset < text.length) {
    const at=haystack.indexOf(needle,offset);
    if (at<0) break;
    const end=at+from.length;
    if ((at===0 || boundary(text[at-1])) && rightBoundary(text,end,prose)) {
      out+=text.slice(offset,at)+to;
      offset=end;
    } else {
      out+=text.slice(offset,end);
      offset=end;
    }
  }
  return out+text.slice(offset);
}

function replaceWindowsPath(text,map,prose=false) {
  const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const pattern=new RegExp(map.source.split("/").map(escape).join("[\\\\/]+"),"gi");
  let out="", offset=0, match;
  while ((match=pattern.exec(text))!==null) {
    const at=match.index,end=at+match[0].length;
    if ((at>0 && !boundary(text[at-1])) || !rightBoundary(text,end,prose)) continue;
    out+=text.slice(offset,at)+map.virtual;
    let stop=end;
    // Spaces are legal within Windows filenames. A quote, line ending or
    // command separator terminates this path span, not its first space.
    if (text[end]==="\\" || text[end]==="/") {
      while (stop<text.length && !/[\r\n"'`<>|;&]/.test(text[stop])) stop++;
    }
    out+=text.slice(end,stop).replace(/[\\/]+/g,"/");
    offset=stop;
    pattern.lastIndex=stop;
  }
  return out+text.slice(offset);
}

function mappings(map) {
  return map ? [map,...(map.additional ?? [])].sort((a,b)=>b.source.length-a.source.length) : [];
}
// Match all roots against the original text in one pass; a replacement is
// never reconsidered as another client's real/virtual path.
function replaceMappedText(text,map,restore,prose) {
  const entries=[];
  const escape=v=>v.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  for(const m of mappings(map)) {
    const from=restore ? m.virtual : m.source;
    const forms=[from];
    if(!restore) {
      const html=from.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
      if(html!==from)forms.push(html);
    }
    for(const value of forms) {
      const pattern=!restore && m.windows ? value.split("/").map(escape).join("[\\\\/]+") : escape(value);
      entries.push({m,re:new RegExp(pattern,!restore && m.windows ? "gi" : "g"),next:null});
    }
  }
  let out="",offset=0;
  while(offset<text.length) {
    let best=null;
    for(const entry of entries) {
      if(!entry.next || entry.next.index<offset) {
        entry.next=null;entry.re.lastIndex=offset;
        let hit;
        while((hit=entry.re.exec(text))!==null) {
          const end=hit.index+hit[0].length;
          if((hit.index===0 || boundary(text[hit.index-1])) && rightBoundary(text,end,prose)) {entry.next=hit;break;}
        }
        if(!entry.next)entry.next={index:Infinity};
      }
      const hit=entry.next;
      if(hit.index!==Infinity && (!best || hit.index<best.at || (hit.index===best.at && hit[0].length>best.length))) best={at:hit.index,length:hit[0].length,m:entry.m};
    }
    if(!best)break;
    const end=best.at+best.length;
    out+=text.slice(offset,best.at)+(restore ? best.m.source : best.m.virtual);
    offset=end;
    if(!restore && best.m.windows && /[\\/]/.test(text[end] ?? "")) {
      // Same Windows suffix convention as single-root normalization.
      let stop=end;
      while(stop<text.length && !/[\r\n"'`<>|;&]/.test(text[stop])) stop++;
      // Another absolute root in the same prose/command is a separate
      // match, even when spaces are legal in this Windows path.
      for(const entry of entries) {
        entry.re.lastIndex=end;
        const hit=entry.re.exec(text);
        if(hit && hit.index<stop && boundary(text[hit.index-1]) && rightBoundary(text,hit.index+hit[0].length,prose))stop=hit.index;
      }
      out+=text.slice(end,stop).replace(/[\\/]+/g,"/");offset=stop;
    }
  }
  return out+text.slice(offset);
}

export function translateText(text, map, restore=false, prose=false) {
  if (!map || typeof text !== "string") return text;
  // Tool argument strings may be JSON serialized inside the protocol JSON.
  const trimmed=text.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      const parsed=JSON.parse(text);
      const changed=JSON.stringify(translateValue(parsed,map,restore,true));
      if (changed!==JSON.stringify(parsed)) return changed;
    } catch { /* A normal text paragraph can also begin with a brace. */ }
  }
  if (map.additional?.length) return replaceMappedText(text,map,restore,prose);
  if (restore) {
    // Return slash-separated Windows paths; accepted by client file APIs and
    // avoids injecting an unescaped backslash into shell/JSON strings.
    return replacePath(text,map.virtual,map.source,false,prose);
  }
  let out=map.windows ? replaceWindowsPath(text,map,prose) : replacePath(text,map.source,map.virtual,false,prose);
  // Environment blocks can contain HTML-escaped path characters.
  const html=map.source.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  if (html!==map.source) out=replacePath(out,html,map.virtual,map.windows,prose);
  return out;
}

export function translateValue(value,map,restore=false,argumentsObject=false) {
  if (typeof value==="string") return translateText(value,map,restore,!argumentsObject);
  if (Array.isArray(value)) return value.map(v=>translateValue(v,map,restore,argumentsObject));
  if (!value || typeof value!=="object" || (!argumentsObject && sealed(value))) return value;
  const out={};
  for (const key of Object.keys(value)) {
    if (!argumentsObject && (protectedKeys.includes(key) || /(?:_id|_ids)$/.test(key))) out[key]=value[key];
    else if (!argumentsObject && ["input_schema","parameters","json_schema"].includes(key)) out[key]=descriptions(value[key],map);
    else out[key]=translateValue(value[key],map,restore,argumentsObject || key==="arguments" ||
      (key==="input" && (value.type==="tool_use" || value.type==="custom_tool_call")));
  }
  return out;
}
function descriptions(value,map) {
  if (Array.isArray(value)) return value.map(v=>descriptions(v,map));
  if (!value || typeof value!=="object") return value;
  const out={};
  for (const key of Object.keys(value)) out[key]=key==="description" ? translateText(value[key],map,false,true) : descriptions(value[key],map);
  return out;
}

// Ordinary response text treats unifiedClientDir as a reserved literal marker.
// This is deliberately separate from boundary-aware tool/request paths and
// does not parse JSON-looking prose or traverse response metadata.
function restoreNarrative(text,map) {
  if(typeof text!=="string") return text;
  const maps=mappings(map).sort((a,b)=>b.virtual.length-a.virtual.length);
  let out="",offset=0;
  while(offset<text.length) {
    let at=-1,matched;
    for(const m of maps) {const next=text.indexOf(m.virtual,offset);if(next>=0 && (at<0 || next<at)){at=next;matched=m;}}
    if(at<0)break;
    out+=text.slice(offset,at)+matched.source;offset=at+matched.virtual.length;
  }
  return out+text.slice(offset);
}
function restoreTextBlock(block,map) {
  if (!block || typeof block!=="object" || sealed(block)) return block;
  if (["text","output_text"].includes(block.type)) return {...block,text:restoreNarrative(block.text,map)};
  if (block.type==="refusal") return {...block,refusal:restoreNarrative(block.refusal,map)};
  return block;
}
function restoreContent(content,map) {
  return Array.isArray(content) ? content.map(block=>restoreTextBlock(block,map)) : restoreNarrative(content,map);
}

// Keep only an unfinished prefix of the configured marker, at most length-1.
// Full markers are restored immediately, even at a delta's last character.
// No EOF/emit API exists: a trailing unfinished prefix cannot be flushed.
function narrativePiece(piece,buffer,map) {
  if (typeof piece!=="string" || !piece) return piece;
  const text=(buffer.tail ?? "")+piece,maps=mappings(map);
  let out="",offset=0;
  while(offset<text.length) {
    let at=-1,matched;
    for(const m of maps) {const next=text.indexOf(m.virtual,offset);if(next>=0 && (at<0 || next<at)){at=next;matched=m;}}
    if(at<0)break;
    out+=text.slice(offset,at)+matched.source;offset=at+matched.virtual.length;
  }
  const rest=text.slice(offset);
  let held=0;
  for(const m of maps) {
    let n=Math.min(m.virtual.length-1,rest.length);
    while(n>held && !m.virtual.startsWith(rest.slice(rest.length-n))) n--;
    held=Math.max(held,n);
  }
  buffer.tail=held ? rest.slice(rest.length-held) : "";
  return out+rest.slice(0,rest.length-held);
}
function narrativeBuffer(buffers,key) {
  return buffers[key] ?? (buffers[key]={});
}
export function restoreResponse(body,map) {
  if (!map) return body;
  if (Array.isArray(body.output)) return {...body,output:body.output.map(value=>restoreOutputItem(value,map))};
  if (Array.isArray(body.choices)) return {...body,choices:body.choices.map(choice=>{
    if (!choice.message) return choice;
    const message={...choice.message};
    if (!sealed(message)) {
      if (message.content!=null) message.content=restoreContent(message.content,map);
      if (typeof message.refusal==="string") message.refusal=restoreNarrative(message.refusal,map);
    }
    if (Array.isArray(message.tool_calls)) message.tool_calls=message.tool_calls.map(call=>call.function
      ? {...call,function:restoreFunction(call.function,map)} : call);
    if (message.function_call) message.function_call=restoreFunction(message.function_call,map);
    return {...choice,message};
  })};
  if (!Array.isArray(body.content)) return body;
  return {...body,content:body.content.map(block=>block.type==="tool_use"
    ? {...block,input:translateValue(block.input,map,true,true)} : restoreTextBlock(block,map))};
}

function restoreOutputItem(value,map) {
  if (value?.type==="message" && !sealed(value)) return {...value,content:restoreContent(value.content,map)};
  if (value?.type==="function_call") return restoreFunction(value,map);
  if (value?.type==="custom_tool_call" && typeof value.input==="string") return {...value,input:translateText(value.input,map,true)};
  return value;
}

function responseBuffer(event,state) {
  const buffers=state.pathResponseItems ?? (state.pathResponseItems=Object.create(null));
  const id=event.item_id ?? event.item?.id;
  const idKey=id!=null ? "id:"+id : null;
  const indexKey=event.output_index!=null ? "index:"+event.output_index : null;
  let buffer=(idKey && buffers[idKey]) || (indexKey && buffers[indexKey]);
  if (buffer && id && buffer.id && buffer.id!==id) buffer=null;
  if (!buffer) buffer={json:"",raw:"",id};
  if (idKey) { buffers[idKey]=buffer; buffer.id=id; }
  if (indexKey) buffers[indexKey]=buffer;
  return buffer;
}

function restoreResponsesEvent(event,state) {
  const map=state.pathMapping;
  switch(event.type) {
    case "response.output_text.delta":
    case "response.refusal.delta": {
      const buffer=responseBuffer(event,state);
      const texts=buffer.texts ?? (buffer.texts=Object.create(null));
      const key=String(event.content_index ?? 0)+":"+event.type;
      return {...event,delta:narrativePiece(event.delta,narrativeBuffer(texts,key),map)};
    }
    case "response.output_text.done":
      return {...event,text:restoreNarrative(event.text,map)};
    case "response.refusal.done":
      return {...event,refusal:restoreNarrative(event.refusal,map)};
    case "response.content_part.added":
    case "response.content_part.done":
      return {...event,part:restoreTextBlock(event.part,map)};
    case "response.output_item.added":
    case "response.output_item.done":
      responseBuffer(event,state);
      return {...event,item:restoreOutputItem(event.item,map)};
    case "response.function_call_arguments.delta":
      return {...event,delta:argumentPiece(event.delta,responseBuffer(event,state),map)};
    case "response.function_call_arguments.done":
      responseBuffer(event,state).json="";
      return {...event,arguments:translateText(event.arguments,map,true)};
    case "response.custom_tool_call_input.delta": {
      const buffer=responseBuffer(event,state);
      return {...event,delta:rawPathPiece(event.delta,buffer,map)};
    }
    case "response.custom_tool_call_input.done": {
      const buffer=responseBuffer(event,state);
      const input=event.input ?? buffer.raw;
      buffer.raw="";
      return {...event,input:translateText(input,map,true)};
    }
    case "response.completed": case "response.incomplete": case "response.failed":
      state.pathResponseItems=Object.create(null);
      return event.response ? {...event,response:restoreResponse(event.response,map)} : event;
    default: return event;
  }
}

// Free-form tools use the same tail principle as the core redaction writer:
// retain only a possible virtual-root prefix, with one source character of
// left context for boundary checks. Never mix tails from different items.
function rawPathPiece(piece,buffer,map) {
  if (typeof piece!=="string") return piece;
  const text=buffer.raw+piece,maps=mappings(map);
  let out="",i=0,previous=buffer.previous;
  while(i<text.length) {
    let matched=null,hold=false;
    if(boundary(previous)) for(const m of maps) {
      if(text[i]!==m.virtual[0])continue;
      const remaining=text.slice(i);
      if(m.virtual.startsWith(remaining)) {hold=true;break;}
      if(remaining.startsWith(m.virtual)) {
        const end=i+m.virtual.length;
        if(end===text.length){hold=true;break;}
        if(boundary(text[end])){matched=m;break;}
      }
    }
    if(hold)break;
    if(matched){out+=matched.source;i+=matched.virtual.length;previous=text[i-1];continue;}
    previous=text[i];out+=text[i++];
  }
  buffer.raw=text.slice(i);buffer.previous=previous;
  return out;
}

function restoreFunction(fn,map) {
  return typeof fn.arguments==="string" ? {...fn,arguments:translateText(fn.arguments,map,true)} : fn;
}

// Like redact.Writer's pieces, a tool argument stream is identified by its
// choice and tool index/ID, never by its changing position in tool_calls[].
// Unlike the core Go writer, middleware cannot emit several events from one
// callback, so keep JSON fragments in that tool's buffer until they parse.
function chatToolBuffer(stream,call,position) {
  const index=call.index!=null ? "index:"+call.index : null;
  const id=typeof call.id==="string" && call.id ? "id:"+call.id : null;
  let buffer=(index && stream[index]) || (id && stream[id]);
  if (buffer && id && buffer.id && buffer.id!==id) buffer=null;
  if (!buffer) buffer={json:"",id};
  if (index) stream[index]=buffer;
  if (id) { stream[id]=buffer; buffer.id=id; }
  if (!index && !id) {
    // Nonstandard chunks with no identity can only be associated by position.
    const fallback="position:"+position;
    buffer=stream[fallback] ?? buffer;
    stream[fallback]=buffer;
  }
  return buffer;
}

function argumentPiece(text,buffer,map) {
  if (typeof text!=="string" || text==="") return text;
  buffer.json+=text;
  try {
    const input=JSON.parse(buffer.json);
    buffer.json="";
    return JSON.stringify(translateValue(input,map,true,true));
  } catch { return ""; }
}

function restoreChatEvent(event,state) {
  if (!state.pathChatChoices) state.pathChatChoices=Object.create(null);
  return {...event,choices:event.choices.map((choice,position)=>{
    const key=String(choice.index ?? position);
    const stream=state.pathChatChoices[key] ?? (state.pathChatChoices[key]=Object.create(null));
    let delta=choice.delta;
    if (delta) {
      delta={...delta};
      if (!sealed(delta)) for (const field of ["content","refusal"]) {
        if (typeof delta[field]==="string") delta[field]=narrativePiece(delta[field],narrativeBuffer(stream,"text:"+field),state.pathMapping);
      }
      if (Array.isArray(delta.tool_calls)) delta.tool_calls=delta.tool_calls.map((call,at)=>{
        const buffer=chatToolBuffer(stream,call,at);
        return typeof call.function?.arguments==="string" ? {...call,function:{...call.function,
          arguments:argumentPiece(call.function.arguments,buffer,state.pathMapping)}} : call;
      });
      if (typeof delta.function_call?.arguments==="string") {
        const buffer=stream.legacy ?? (stream.legacy={json:""});
        delta.function_call={...delta.function_call,arguments:argumentPiece(delta.function_call.arguments,buffer,state.pathMapping)};
      }
    }
    if (choice.finish_reason!=null) delete state.pathChatChoices[key];
    return delta ? {...choice,delta} : choice;
  })};
}

export function restoreEvent(event,state) {
  const map=state.pathMapping;
  if (!map) return event;
  if (typeof event.type==="string" && event.type.startsWith("response.")) return restoreResponsesEvent(event,state);
  if (Array.isArray(event.choices)) return restoreChatEvent(event,state);
  if (!state.pathToolBlocks) state.pathToolBlocks={};
  const key=String(event.index);
  const texts=state.pathTextBlocks ?? (state.pathTextBlocks=Object.create(null));
  if (event.type==="content_block_start") {
    texts[key]={sealed:sealed(event.content_block ?? {})};
    if (event.content_block?.type==="text" && !texts[key].sealed) {
      const text=narrativePiece(event.content_block.text,texts[key],map);
      return {...event,content_block:{...event.content_block,text}};
    }
  }
  if (event.type==="content_block_delta" && event.delta?.type==="text_delta") {
    const buffer=narrativeBuffer(texts,key);
    if (buffer.sealed || sealed(event.delta)) return event;
    return {...event,delta:{...event.delta,text:narrativePiece(event.delta.text,buffer,map)}};
  }
  if (event.type==="content_block_start" && event.content_block?.type==="tool_use") {
    state.pathToolBlocks[key]={json:""};
    return {...event,content_block:{...event.content_block,input:translateValue(event.content_block.input,map,true,true)}};
  }
  if (event.type==="content_block_delta" && event.delta?.type==="input_json_delta" && state.pathToolBlocks[key]) {
    const block=state.pathToolBlocks[key];
    block.json+=event.delta.partial_json ?? "";
    try {
      const input=JSON.parse(block.json);
      block.json="";
      return {...event,delta:{...event.delta,partial_json:JSON.stringify(translateValue(input,map,true,true))}};
    } catch {
      // Empty deltas preserve event ordering while the JSON remains incomplete.
      return {...event,delta:{...event.delta,partial_json:""}};
    }
  }
  if (event.type==="content_block_stop") {
    delete state.pathToolBlocks[key];delete texts[key];
  }
  if (event.type==="message_stop" || event.type==="error") {
    state.pathToolBlocks={};state.pathTextBlocks=Object.create(null);
  }
  return event;
}
