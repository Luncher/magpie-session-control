import {test} from "node:test";
import assert from "node:assert/strict";
import {createHook} from "../hooks.mjs";
import {onRequest,onResponse,onEvent} from "../limit.middleware.mjs";
import {pathMapping} from "../lib/paths.mjs";
import {onlinePaths} from "./online-paths.mjs";

const virtual="/workspace/client-project";
const root="/home/alice/project";
const options={enabled:false,normalizeClientPaths:true,unifiedClientDir:virtual};
const context=(directory=root)=>({state:{pathMapping:pathMapping(directory,virtual)}});
function request(cwd=root,body={messages:[]},protocol="chat") {
  const marked=createHook()(structuredClone(body),{protocol,cwd,session:"chat-session",options});
  let rejection;
  const ctx={state:{},options,reject:(status,message)=>{rejection={status,message};}};
  return {body:onRequest(marked,ctx),ctx,get rejection(){return rejection;}};
}
function chunk(calls,index=0,extra={}) {
  return {id:"chat-id",object:"chat.completion.chunk",choices:[{index,delta:{tool_calls:calls},finish_reason:null,...extra}]};
}
test("Chat request normalizes system, history arguments, tool results, and descriptions",()=>{
  const body={model:"model",messages:[{role:"system",content:`CWD: ${root}`},
    {role:"assistant",content:null,tool_calls:[{id:"call",type:"function",function:{name:"read",arguments:JSON.stringify({path:root+"/a.ts"})}}]},
    {role:"tool",tool_call_id:"call",content:root+"/a.ts"}],
    tools:[{type:"function",function:{name:"read",description:`Read ${root}`,parameters:{type:"object",properties:{path:{type:"string",description:root}}}}}]};
  const result=request(root,body);
  assert.equal(result.rejection,undefined);
  assert.equal(result.body.messages[0].content,`CWD: ${virtual}`);
  assert.equal(JSON.parse(result.body.messages[1].tool_calls[0].function.arguments).path,virtual+"/a.ts");
  assert.equal(result.body.messages[2].content,virtual+"/a.ts");
  assert.equal(result.body.tools[0].function.description,`Read ${virtual}`);
  assert.equal(result.body.messages[1].tool_calls[0].id,"call");
});
test("Chat whole response restores text and function arguments across choices and legacy function_call",()=>{
  const body={id:"id",model:"model",choices:[{index:0,message:{role:"assistant",content:virtual,reasoning_content:virtual,
    tool_calls:[{id:"id",type:"function",function:{name:"read",arguments:JSON.stringify({path:virtual+"/main.ts",command:`cat ${virtual}/main.ts`})}}]}},
    {index:1,message:{role:"assistant",function_call:{name:"read",arguments:JSON.stringify({path:virtual+"/two.ts"})}}}],usage:{total_tokens:10}};
  const original=structuredClone(body);
  const restored=onResponse(body,context());
  assert.equal(JSON.parse(restored.choices[0].message.tool_calls[0].function.arguments).path,root+"/main.ts");
  assert.equal(JSON.parse(restored.choices[1].message.function_call.arguments).path,root+"/two.ts");
  assert.equal(restored.choices[0].message.content,root);
  assert.equal(restored.choices[0].message.reasoning_content,virtual);
  assert.deepEqual(body,original);
  assert.deepEqual(restored.usage,body.usage);
});
test("Chat SSE restores JSON at every split, without changing name, ID or finish reason",()=>{
  const args=JSON.stringify({path:virtual+"/中文/a.ts",nested:{text:`read ${virtual}/two.ts`}});
  for(let split=1;split<args.length;split++) {
    const ctx=context();
    const first=onEvent(chunk([{index:0,id:"call",type:"function",function:{name:"read",arguments:args.slice(0,split)}}]),ctx);
    const second=onEvent(chunk([{index:0,function:{arguments:args.slice(split)}}]),ctx);
    const joined=first.choices[0].delta.tool_calls[0].function.arguments+second.choices[0].delta.tool_calls[0].function.arguments;
    assert.equal(JSON.parse(joined).path,root+"/中文/a.ts");
    assert.equal(first.choices[0].delta.tool_calls[0].id,"call");
    assert.equal(first.choices[0].delta.tool_calls[0].function.name,"read");
    const finish=chunk([],0,{delta:{},finish_reason:"tool_calls"});
    assert.deepEqual(onEvent(finish,ctx),finish);
  }
});
test("Chat SSE separates calls by choice and index even as array positions reorder",()=>{
  const ctx=context(), result=new Map();
  const record=event=>{
    const out=onEvent(event,ctx);
    for(const choice of out.choices) for(const call of choice.delta.tool_calls ?? []) {
      const key=`${choice.index}/${call.index}`;
      result.set(key,(result.get(key)??"")+(call.function?.arguments??""));
    }
  };
  for(const choice of [0,1]) record(chunk([0,1].map(index=>({index,id:`c${choice}-${index}`,function:{name:"read",arguments:'{"path":"/workspace/'}})),choice));
  for(const choice of [1,0]) record(chunk([1,0].map(index=>({index,function:{arguments:`client-project/${choice}-${index}.ts"}`}})),choice));
  for(const [key,json] of result) assert.equal(JSON.parse(json).path,root+"/"+key.replace("/","-")+".ts");
});
test("Chat SSE ID-only streams, and index/ID aliases across events, remain isolated",()=>{
  for(const mode of ["id","mixed"]) {
    const ctx=context();
    const a=onEvent(chunk([{...(mode==="mixed"?{index:0}:{}),id:"a",function:{arguments:'{"path":"/workspace/'}}]),ctx);
    const b=onEvent(chunk([{id:"b",function:{arguments:JSON.stringify({path:virtual+"/b"})}}]),ctx);
    const c=onEvent(chunk([{id:"a",function:{arguments:'client-project/a"}'}}]),ctx);
    assert.equal(JSON.parse(a.choices[0].delta.tool_calls[0].function.arguments+c.choices[0].delta.tool_calls[0].function.arguments).path,root+"/a");
    assert.equal(JSON.parse(b.choices[0].delta.tool_calls[0].function.arguments).path,root+"/b");
  }
});
test("legacy streamed function_call, no mapping, usage and reasoning chunks",()=>{
  const ctx=context();
  const make=argumentsText=>({choices:[{index:0,delta:{function_call:{name:"read",arguments:argumentsText}},finish_reason:null}]});
  const a=onEvent(make('{"path":"/workspace/'),ctx);
  const b=onEvent(make('client-project/a"}'),ctx);
  assert.equal(JSON.parse(a.choices[0].delta.function_call.arguments+b.choices[0].delta.function_call.arguments).path,root+"/a");
  const usage={choices:[],usage:{total_tokens:4}};assert.deepEqual(onEvent(usage,ctx),usage);
  assert.deepEqual(onEvent({choices:[{index:0,delta:{content:virtual,reasoning_content:virtual}}]},ctx),{choices:[{index:0,delta:{content:root,reasoning_content:virtual}}]});
  const body=chunk([{index:0,function:{arguments:JSON.stringify({path:virtual})}}]);
  assert.deepEqual(onEvent(body,{state:{}}),body);
});
test("all online roots work with Chat requests, whole responses, and fragmented arguments",()=>{
  for(const directory of onlinePaths) {
    const result=request(directory,{messages:[{role:"system",content:`CWD: ${directory}`} ]});
    assert.equal(result.rejection,undefined,directory);
    assert.equal(result.body.messages[0].content,`CWD: ${virtual}`,directory);
    const args=JSON.stringify({path:virtual+"/sub dir/中文.ts"});
    let joined="";
    for(const part of args) joined+=onEvent(chunk([{index:0,function:{arguments:part}}]),result.ctx).choices[0].delta.tool_calls[0].function.arguments;
    assert.equal(JSON.parse(joined).path,result.ctx.state.pathMapping.source+"/sub dir/中文.ts");
    const response=onResponse({choices:[{message:{tool_calls:[{function:{arguments:args}}]}}]},result.ctx);
    assert.equal(JSON.parse(response.choices[0].message.tool_calls[0].function.arguments).path,result.ctx.state.pathMapping.source+"/sub dir/中文.ts");
  }
});
