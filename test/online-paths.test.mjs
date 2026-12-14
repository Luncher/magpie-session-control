import {test} from "node:test";
import assert from "node:assert/strict";
import {onlinePaths} from "./online-paths.mjs";
import {createHook} from "../hooks.mjs";
import {onRequest,onResponse,onEvent} from "../limit.middleware.mjs";
import {cleanRoot,translateText,pathMapping} from "../lib/paths.mjs";

const virtual="/workspace/client-project";
const options={normalizeClientPaths:true,enabled:false,unifiedClientDir:virtual};
function request(hook,cwd,session,body) {
  let rejection;
  const ctx={state:{},options,reject:(status,message)=>{rejection={status,message};}};
  const marked=hook(body,{cwd,session,protocol:"anthropic",options});
  const out=onRequest(marked,ctx);
  assert.equal(rejection,undefined,JSON.stringify(rejection));
  return {out,ctx};
}
for (const [index,root] of onlinePaths.entries()) {
  test(`online path ${index+1}: ${root}`,()=>{
    const hook=createHook();
    const separator=root.includes("\\") ? "\\" : "/";
    const file=root+separator+"子目录 with space"+separator+"file.ts";
    const result=request(hook,root,`online-${index}`,{
      system:`Primary working directory: ${root}`,
      tools:[{name:"read",description:`Read ${file}`,input_schema:{type:"object"}}],
      messages:[{role:"assistant",content:[{type:"tool_use",id:"call",name:"read",input:{path:file}}]},
        {role:"user",content:[{type:"tool_result",tool_use_id:"call",content:`Found ${file}`}]}],
    });
    assert.equal(result.out.system,`Primary working directory: ${virtual}`);
    assert.equal(result.out.messages[0].content[0].input.path,virtual+"/子目录 with space/file.ts");
    assert.equal(result.out.messages[1].content[0].content,`Found ${virtual}/子目录 with space/file.ts`);
    assert.equal(result.out.tools[0].description,`Read ${virtual}/子目录 with space/file.ts`);
    const restored=onResponse({content:[{type:"tool_use",input:{path:virtual+"/子目录 with space/file.ts"}}]},result.ctx);
    assert.equal(restored.content[0].input.path,cleanRoot(root)+"/子目录 with space/file.ts");
    const args=JSON.stringify({path:virtual+"/子目录 with space/file.ts"});
    onEvent({type:"content_block_start",index:0,content_block:{type:"tool_use",input:{}}},result.ctx);
    let json="";
    for(const char of args) json+=onEvent({type:"content_block_delta",index:0,delta:{type:"input_json_delta",partial_json:char}},result.ctx).delta.partial_json;
    assert.equal(JSON.parse(json).path,cleanRoot(root)+"/子目录 with space/file.ts");
  });
}
test("listed descendants match the original session root and preserve their suffix",()=>{
  for (const root of onlinePaths) {
    const normalized=cleanRoot(root);
    const descendants=onlinePaths.filter(path=>cleanRoot(path).startsWith(normalized+"/"));
    const hook=createHook();
    request(hook,root,"tree",{system:`CWD: ${root}`,messages:[]});
    for(const child of descendants) {
      const result=request(hook,child,"tree",{system:`Primary working directory: ${child}`,messages:[]});
      assert.equal(result.out.system,`Primary working directory: ${virtual}${cleanRoot(child).slice(normalized.length)}`);
    }
  }
});
test("Windows variants: single/double/mixed separators, case, and slash-normalized spelling",()=>{
  const repeated=onlinePaths.find(path=>path.includes("qq147"));
  const canonical=repeated.replace(/\\+/g,"/");
  const map=pathMapping(repeated,virtual);
  for(const form of [repeated,repeated.replace(/\\+/g,"\\"),canonical,canonical.toLowerCase()]) {
    assert.equal(translateText(form+"/web/main.ts",map),virtual+"/web/main.ts",form);
  }
});
test("similar online prefixes never match sibling projects or underscore suffixes",()=>{
  for(const [root,sibling] of [
    ["/root/project/user0_project/marvis-cloud-agent","/root/project/user0_project/marvis-cloud-agent-2"],
    ["D:\\files\\code\\proj\\marvis\\问题分析\\启动失败","D:\\files\\code\\proj\\marvis\\问题分析\\启动失败_分析\\summaries"],
  ]) {
    const map=pathMapping(root,virtual);
    assert.equal(translateText(sibling,map),sibling);
    assert.equal(translateText(root+"/worker",map),virtual+"/worker");
    const hook=createHook();
    request(hook,root,"same",{system:`CWD: ${root}`,messages:[]});
    let status;
    const marked=hook({system:`CWD: ${sibling}`,messages:[]},{cwd:sibling,session:"same",protocol:"anthropic",options});
    onRequest(marked,{state:{},options,reject:s=>{status=s;}});
    assert.equal(status,409);
  }
});
