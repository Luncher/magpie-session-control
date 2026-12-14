import {test} from "node:test";
import assert from "node:assert/strict";
import {createHook} from "../hooks.mjs";
import {onRequest,onResponse,onEvent} from "../limit.middleware.mjs";
import {pathMapping} from "../lib/paths.mjs";
import {onlinePaths} from "./online-paths.mjs";
const virtual="/workspace/client-project",root="/home/alice/project";
const context=()=>({state:{pathMapping:pathMapping(root,virtual)}});
const item=(argumentsText)=>({type:"function_call",id:"fc-1",call_id:"call-1",name:"read",arguments:argumentsText});
const args=JSON.stringify({path:virtual+"/中文/main.ts"});
test("Responses requests normalize instructions, input text, calls and tool outputs",()=>{
  const options={enabled:false,normalizeClientPaths:true};
  const body={model:"model",instructions:`CWD: ${root}`,previous_response_id:"resp-1",input:[
    {role:"user",content:[{type:"input_text",text:`<cwd>${root}</cwd>`}]},
    item(JSON.stringify({path:root+"/file"})),{type:"function_call_output",call_id:"call-1",output:root+"/file"},
    {type:"custom_tool_call",id:"ct",call_id:"patch",name:"apply_patch",input:`*** Update File: ${root}/file\n`},
    {type:"reasoning",id:"reason",encrypted_content:root,summary:[]},
  ]};
  const marked=createHook()(body,{session:"s",cwd:root,protocol:"responses",options});
  let rejection;
  const out=onRequest(marked,{state:{},options,reject:s=>{rejection=s;}});
  assert.equal(rejection,undefined);
  assert.equal(out.instructions,`CWD: ${virtual}`);
  assert.equal(JSON.parse(out.input[1].arguments).path,virtual+"/file");
  assert.equal(out.input[2].output,virtual+"/file");
  assert.equal(out.input[3].input,`*** Update File: ${virtual}/file\n`);
  assert.equal(out.input[4].encrypted_content,root);
  assert.equal(out.previous_response_id,"resp-1");
});
test("Responses full output and completed/added/done snapshots restore text and tool arguments",()=>{
  const ctx=context();
  const output=[item(args),{type:"custom_tool_call",id:"ct",call_id:"patch",name:"apply_patch",input:`*** Update File: ${virtual}/file\n`},
    {type:"message",content:[{type:"output_text",text:virtual}]},{type:"reasoning",encrypted_content:virtual,summary:[]}];
  const body={id:"resp",output,usage:{total_tokens:4}};
  const whole=onResponse(body,ctx);
  assert.equal(JSON.parse(whole.output[0].arguments).path,root+"/中文/main.ts");
  assert.equal(whole.output[1].input,`*** Update File: ${root}/file\n`);
  assert.equal(whole.output[2].content[0].text,root);
  assert.deepEqual(whole.output[3],output[3]);
  for(const type of ["response.completed","response.incomplete","response.failed"]) {
    const event=onEvent({type,response:body,sequence_number:11},ctx);
    assert.deepEqual(event.response,whole);
    assert.equal(event.sequence_number,11);
  }
  for(const type of ["response.output_item.added","response.output_item.done"]) {
    assert.equal(JSON.parse(onEvent({type,output_index:2,item:item(args)},ctx).item.arguments).path,root+"/中文/main.ts");
  }
});
test("Responses function argument streams restore at every split and all done forms",()=>{
  for(let split=1;split<args.length;split++) {
    const ctx=context();
    onEvent({type:"response.output_item.added",output_index:0,item:item("")},ctx);
    const first=onEvent({type:"response.function_call_arguments.delta",item_id:"fc-1",output_index:0,delta:args.slice(0,split)},ctx);
    const second=onEvent({type:"response.function_call_arguments.delta",item_id:"fc-1",output_index:0,delta:args.slice(split)},ctx);
    assert.equal(JSON.parse(first.delta+second.delta).path,root+"/中文/main.ts");
    const done=onEvent({type:"response.function_call_arguments.done",item_id:"fc-1",output_index:0,arguments:args},ctx);
    assert.equal(JSON.parse(done.arguments).path,root+"/中文/main.ts");
  }
});
test("Responses interleaved ID-only and index-only items have separate buffers",()=>{
  const ctx=context();
  const delta=(identity,text)=>onEvent({type:"response.function_call_arguments.delta",...identity,delta:text},ctx).delta;
  const a=delta({item_id:"a"},'{"path":"/workspace/');
  const b=delta({output_index:1},JSON.stringify({path:virtual+"/b"}));
  const c=delta({item_id:"a"},'client-project/a"}');
  assert.equal(JSON.parse(a+c).path,root+"/a");
  assert.equal(JSON.parse(b).path,root+"/b");
});
test("Responses custom tool raw input restores patch paths across every split",()=>{
  const ctx=context(),input=`*** Begin Patch\n*** Update File: ${virtual}/file\n*** End Patch`;
  let joined="";
  for(const char of input) joined+=onEvent({type:"response.custom_tool_call_input.delta",item_id:"ct",output_index:1,delta:char},ctx).delta;
  assert.equal(joined,input.replace(virtual,root));
  const done=onEvent({type:"response.custom_tool_call_input.done",item_id:"ct",output_index:1,input},ctx);
  assert.equal(done.input,input.replace(virtual,root));
  for(let split=1;split<input.length;split++) {
    const ctx=context();
    const output=[input.slice(0,split),input.slice(split)].map(delta=>onEvent({type:"response.custom_tool_call_input.delta",item_id:"ct",output_index:1,delta},ctx).delta).join("");
    assert.equal(output,input.replace(virtual,root));
  }
});
test("Responses raw tool tails stay with their own item and preserve boundaries",()=>{
  const ctx=context();
  const delta=(item_id,text)=>onEvent({type:"response.custom_tool_call_input.delta",item_id,delta:text},ctx).delta;
  const a=delta("a","read /workspace/client-");
  const b=delta("b",`other ${virtual}-other /prefix${virtual} ${virtual}/b`);
  const c=delta("a","project/a");
  assert.equal(a+c,`read ${root}/a`);
  assert.equal(b,`other ${virtual}-other /prefix${virtual} ${root}/b`);
});
test("Responses uncertain text tails, obfuscation, encrypted reasoning and unknown events are unchanged",()=>{
  const ctx=context();
  for(const event of [
    {type:"response.output_text.delta",delta:virtual,obfuscation:"abc"},
    {type:"response.reasoning_summary_text.delta",delta:virtual},
    {type:"response.output_item.done",item:{type:"reasoning",encrypted_content:virtual}},
    {type:"unknown",input:virtual},
  ]) assert.deepEqual(onEvent(event,ctx),event);
});
test("all online cwd values normalize and restore Responses tool output",()=>{
  for(const cwd of onlinePaths) {
    const options={enabled:false,normalizeClientPaths:true},ctx={state:{},options,reject:s=>assert.fail(`status ${s}`)};
    const body=createHook()({instructions:`CWD: ${cwd}`,input:[]},{cwd,session:"s",protocol:"responses",options});
    assert.equal(onRequest(body,ctx).instructions,`CWD: ${virtual}`);
    const output=onResponse({output:[item(args)]},ctx);
    assert.equal(JSON.parse(output.output[0].arguments).path,ctx.state.pathMapping.source+"/中文/main.ts");
  }
});
