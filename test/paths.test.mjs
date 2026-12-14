import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHook} from "../hooks.mjs";
import {onRequest,onResponse,onEvent} from "../limit.middleware.mjs";
import {pathMapping,translateValue,translateText} from "../lib/paths.mjs";
import {MARKER} from "../lib/config.mjs";

const virtual="/workspace/client-project";
const options={normalizeClientPaths:true,unifiedClientDir:virtual,dailyNewSessions:20};
function pipeline(hook,root,session="s",body={system:`Primary working directory: ${root}`,messages:[]},changes={},key="key") {
  const settings={...options,...changes};
  const marked=hook(structuredClone(body),{protocol:"anthropic",cwd:root,session,key:{id:key},agent:"claude",options:settings});
  let rejected;
  const ctx={state:{},options:settings,reject:(status,message)=>{rejected={status,message};}};
  const output=onRequest(marked,ctx);
  return {body:output,ctx,rejected};
}
test("different client roots normalize to one value and restore per request without leaking mappings",()=>{
  const hook=createHook();
  const a=pipeline(hook,"/Users/alice/demo","same",undefined,{},"a");
  const b=pipeline(hook,"/home/bob/project","same",undefined,{},"b");
  assert.equal(a.body.system,`Primary working directory: ${virtual}`);
  assert.equal(b.body.system,a.body.system);
  assert.equal(MARKER in a.body,false);
  const reply={content:[{type:"tool_use",id:"call",name:"read",input:{path:virtual+"/src/main.ts"}}]};
  assert.equal(onResponse(reply,a.ctx).content[0].input.path,"/Users/alice/demo/src/main.ts");
  assert.equal(onResponse(reply,b.ctx).content[0].input.path,"/home/bob/project/src/main.ts");
});
test("request text, old tool calls, tool results, tool descriptions and JSON commands normalize",()=>{
  const root="/home/alice/project";
  const body={model:"claude-test",system:`CWD: ${root}`,tools:[{name:"read",description:`Read under ${root}`,input_schema:{type:"object",properties:{path:{type:"string",description:`Inside ${root}`,enum:[root]}}}}],messages:[
    {role:"assistant",content:[{type:"tool_use",id:"call-1",name:"read",input:{path:root+"/main.ts",name:root+"/custom"}}]},
    {role:"user",content:[{type:"tool_result",tool_use_id:"call-1",content:`Found ${root}/main.ts`}]},
    {role:"user",content:JSON.stringify({command:`cd ${root} && pwd`})},
  ]};
  const result=pipeline(createHook(),root,"s",body);
  assert.equal(result.rejected,undefined);
  assert.equal(result.body.tools[0].description,`Read under ${virtual}`);
  assert.equal(result.body.tools[0].input_schema.properties.path.description,`Inside ${virtual}`);
  assert.deepEqual(result.body.tools[0].input_schema.properties.path.enum,[root]);
  assert.equal(result.body.messages[0].content[0].input.path,virtual+"/main.ts");
  assert.equal(result.body.messages[0].content[0].input.name,virtual+"/custom");
  assert.equal(result.body.messages[1].content[0].content,`Found ${virtual}/main.ts`);
  assert.equal(JSON.parse(result.body.messages[2].content).command,`cd ${virtual} && pwd`);
});
test("signed thinking, protocol identifiers, URLs and schema structure stay intact",()=>{
  const root="/home/alice/project",map=pathMapping(root,virtual);
  const body={model:root,id:root,metadata:{user_id:root},messages:[{role:"assistant",content:[
    {type:"thinking",thinking:`Look at ${root}`,signature:"signed"},
    {type:"redacted_thinking",data:root},
    {type:"image",source:{type:"base64",data:root,media_type:"image/png"}},
  ]}]};
  assert.deepEqual(translateValue(body,map),body);
  assert.equal(translateText("https://example.test"+root,map),"https://example.test"+root);
  const reply={content:[{type:"thinking",thinking:virtual,signature:"s"},{type:"text",text:virtual}]};
  const restored=onResponse(reply,{state:{pathMapping:map}});
  assert.deepEqual(restored.content[0],reply.content[0]);
  assert.equal(restored.content[1].text,root);
});
test("boundaries, spaces, Unicode and HTML escaped environment paths",()=>{
  const root="/Users/me/a&b <中文> space";
  const map=pathMapping(root,virtual);
  assert.equal(translateText(`dir: ${root}/src/a.ts`,map),`dir: ${virtual}/src/a.ts`);
  assert.equal(translateText(root+"-other",map),root+"-other");
  assert.equal(translateText("/prefix"+root,map),"/prefix"+root);
  assert.equal(translateText("Primary working directory: /Users/me/a&amp;b &lt;中文&gt; space",map),`Primary working directory: ${virtual}`);
  const result=pipeline(createHook(),root);
  assert.equal(result.rejected,undefined); // Unicode marker HMAC is ASCII escaped.
  assert.equal(result.body.system,`Primary working directory: ${virtual}`);
});
test("Windows input paths normalize and tool paths restore to Windows slash notation",()=>{
  const root="C:\\Users\\Alice\\Project";
  const result=pipeline(createHook(),root,"s",{system:`CWD: ${root}`,messages:[{role:"user",content:JSON.stringify({path:root+"\\src\\main.ts"})}]});
  assert.equal(result.rejected,undefined);
  assert.equal(result.body.system,`CWD: ${virtual}`);
  assert.equal(JSON.parse(result.body.messages[0].content).path,virtual+"/src/main.ts");
  const response=onResponse({content:[{type:"tool_use",input:{path:virtual+"/src/main.ts"}}]},result.ctx);
  assert.equal(response.content[0].input.path,"C:/Users/Alice/Project/src/main.ts");
});
test("a session retains its root when cwd moves to a descendant or disappears",()=>{
  const hook=createHook();
  pipeline(hook,"/project/root");
  const next=pipeline(hook,"/project/root/src");
  assert.equal(next.body.system,`Primary working directory: ${virtual}/src`);
  const later=pipeline(hook,"","s",{messages:[{role:"user",content:"read /project/root/main.ts"}]});
  assert.equal(later.body.messages[0].content,`read ${virtual}/main.ts`);
  assert.equal(pipeline(hook,"/elsewhere/root").rejected.status,409);
});
test("no cwd is a no-op, missing session allowed uses request-scoped mapping, disabled quota is independent",()=>{
  const hook=createHook();
  const missing=pipeline(hook,"","s",{messages:[{role:"user",content:"hi"}]});
  assert.equal(missing.ctx.state.pathMapping,null);
  const untracked=pipeline(hook,"/client/root","",undefined,{rejectMissingSession:false});
  assert.equal(untracked.rejected,undefined);
  assert.equal(untracked.body.system,`Primary working directory: ${virtual}`);
  const quotaOff=pipeline(hook,"/client/root","s",undefined,{enabled:false});
  assert.equal(quotaOff.rejected,undefined);
  assert.equal(quotaOff.body.system,`Primary working directory: ${virtual}`);
  const off=pipeline(hook,"/client/root","s",undefined,{normalizeClientPaths:false});
  assert.equal(off.body.system,"Primary working directory: /client/root");
});
test("existing gateway directory is rejected without using daily quota",()=>{
  const dir=mkdtempSync(join(tmpdir(),"session-path-existing-"));
  try {
    const hook=createHook();
    assert.equal(pipeline(hook,"/client/root","s",undefined,{unifiedClientDir:dir,dailyNewSessions:1}).rejected.status,503);
    assert.equal(pipeline(hook,"/client/root","another",undefined,{dailyNewSessions:1}).rejected,undefined);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test("unsupported protocols fail explicitly when normalization is requested",()=>{
  const settings={...options,enabled:false};
  const body=createHook()({messages:[]},{protocol:"gemini",session:"s",cwd:"/client/root",options:settings});
  let status;
  onRequest(body,{state:{},options:settings,reject:s=>{status=s;}});
  assert.equal(status,400);
});
test("Messages streamed tool JSON restores correctly at every possible chunk boundary",()=>{
  const args=JSON.stringify({command:`cat ${virtual}/src/中文.ts`,path:virtual+"/file.txt"});
  for(let split=1;split<args.length;split++) {
    const ctx={state:{pathMapping:pathMapping("/home/alice/project",virtual)}};
    const start={type:"content_block_start",index:1,content_block:{type:"tool_use",id:"call",name:"read",input:{}}};
    onEvent(start,ctx);
    const parts=[args.slice(0,split),args.slice(split)].map(partial_json=>onEvent({type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json}},ctx).delta.partial_json);
    assert.deepEqual(JSON.parse(parts.join("")),{command:"cat /home/alice/project/src/中文.ts",path:"/home/alice/project/file.txt"});
    onEvent({type:"content_block_stop",index:1},ctx);
    assert.deepEqual(ctx.state.pathToolBlocks,{});
  }
});
test("interleaved tool blocks have separate buffers; text/signature events stay identical",()=>{
  const ctx={state:{pathMapping:pathMapping("/client/root",virtual)}};
  for(const index of [1,2]) onEvent({type:"content_block_start",index,content_block:{type:"tool_use",input:{}}},ctx);
  onEvent({type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json:'{"path":"/workspace/'}},ctx);
  const second=onEvent({type:"content_block_delta",index:2,delta:{type:"input_json_delta",partial_json:JSON.stringify({path:virtual+"/two"})}},ctx);
  assert.equal(JSON.parse(second.delta.partial_json).path,"/client/root/two");
  const first=onEvent({type:"content_block_delta",index:1,delta:{type:"input_json_delta",partial_json:'client-project/one"}'}},ctx);
  assert.equal(JSON.parse(first.delta.partial_json).path,"/client/root/one");
  const signature={type:"content_block_delta",index:0,delta:{type:"signature_delta",signature:virtual}};
  assert.deepEqual(onEvent(signature,ctx),signature);
});
