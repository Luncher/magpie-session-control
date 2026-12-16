import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHook} from '../hooks.mjs';
import {onRequest,onResponse,onEvent} from '../limit.middleware.mjs';
import {configuration} from '../lib/config.mjs';
import {memoryDirectories} from '../lib/memory.mjs';
const root='/Users/alice/project',mem='/Users/alice/.claude/projects/-Users-alice-project/memory';
const workspace='/__client_workspace__',virtual='/__client_memory__';
const declaration=m=>`# Memory\n\nYou have a persistent file-based memory at \`${m}/\`.`;
function pipeline(hook=createHook(),{cwd=root,memory=mem,session='s',key='k',options={},body,protocol='anthropic'}={}){
 const opts={enabled:false,normalizeClientPaths:true,...options};
 const input=body??{system:`CWD: ${cwd}\n${memory?declaration(memory):''}`,messages:[]};
 const marked=hook(structuredClone(input),{cwd,session,agent:'claude',key:{id:key},protocol,options:opts});
 let rejected;const ctx={state:{},options:opts,reject:(status,message)=>{rejected={status,message};}};
 return {out:onRequest(marked,ctx),ctx,rejected};
}
test('memory directory discovery only reads explicit client text instructions in all protocols',()=>{
 assert.deepEqual(memoryDirectories({system:[{type:'text',text:declaration(mem)}],instructions:declaration(mem),messages:[{role:'user',content:declaration(mem)}]}),[mem]);
 for(const body of [{messages:[{role:'assistant',content:declaration(mem)}]},{messages:[{role:'user',content:[{type:'tool_result',content:declaration(mem)}]}]},{tools:[{description:declaration(mem)}]},{system:[{type:'text',text:declaration(mem),signature:'sig'}]}])assert.deepEqual(memoryDirectories(body),[]);
 const {out,rejected}=pipeline();assert.equal(rejected,undefined);assert.equal(out.system,`CWD: ${workspace}\n${declaration(virtual)}`);
});
test('memory maps survive missing declarations and cwd, and isolate sessions/key namespaces',()=>{
 const hook=createHook(),a=pipeline(hook),b=pipeline(hook,{session:'s',key:'b',cwd:'/home/bob/project',memory:'/home/bob/memory'});
 const reply={content:[{type:'tool_use',input:{file_path:virtual+'/MEMORY.md',project:workspace+'/file'}}]};
 assert.equal(onResponse(reply,a.ctx).content[0].input.file_path,mem+'/MEMORY.md');
 assert.equal(onResponse(reply,b.ctx).content[0].input.file_path,'/home/bob/memory/MEMORY.md');
 const next=pipeline(hook,{cwd:'',memory:'',body:{messages:[{role:'user',content:`read ${mem}/MEMORY.md`}]}});
 assert.equal(next.out.messages[0].content,`read ${virtual}/MEMORY.md`);
 assert.equal(onResponse(reply,next.ctx).content[0].input.project,root+'/file');
 assert.equal(pipeline(hook,{memory:'/other/memory'}).rejected.status,409);
 assert.equal(pipeline(hook,{session:'new',memory:'/other/memory'}).rejected,undefined);
});
test('memory-only mapping works without cwd; missing declarations never guess; missing IDs are request scoped',()=>{
 const a=pipeline(undefined,{cwd:''});assert.equal(a.rejected,undefined);assert.equal(onResponse({content:[{type:'text',text:virtual}]},a.ctx).content[0].text,mem);
 assert.equal(pipeline(undefined,{cwd:'',memory:''}).ctx.state.pathMapping,null);
 const hook=createHook(),first=pipeline(hook,{session:'',options:{rejectMissingSession:false}});
 assert.equal(first.rejected,undefined);
 assert.equal(pipeline(hook,{session:'',memory:'',cwd:''}).ctx.state.pathMapping,null);
 const off=pipeline(undefined,{options:{normalizeClientPaths:false}});assert.equal(off.out.system,`CWD: ${root}\n${declaration(mem)}`);
});
test('request rewrites tool history and descriptions but retains schema enums, signed blocks and URL IDs',()=>{
 const body={system:declaration(mem),tools:[{name:'read',description:mem+'/MEMORY.md',input_schema:{description:mem,enum:[mem]}}],messages:[{role:'user',content:[{type:'tool_result',content:mem+'/MEMORY.md'}]},{role:'assistant',content:[{type:'tool_use',id:mem,input:{file:mem+'/a',project:root+'/b'}},{type:'thinking',thinking:mem,signature:'sig'}]}],url:'https://example.test'+mem};
 const {out}=pipeline(undefined,{body});assert.equal(out.tools[0].description,virtual+'/MEMORY.md');assert.equal(out.tools[0].input_schema.description,virtual);assert.deepEqual(out.tools[0].input_schema.enum,[mem]);
 assert.equal(out.messages[0].content[0].content,virtual+'/MEMORY.md');assert.equal(out.messages[1].content[0].input.file,virtual+'/a');assert.equal(out.messages[1].content[0].input.project,workspace+'/b');assert.equal(out.messages[1].content[0].id,mem);assert.equal(out.messages[1].content[1].thinking,mem);assert.equal(out.url,body.url);
});
test('overlapping real roots use longest match without rescanning generated replacements',()=>{
 const nested=root+'/memory';const {out,ctx}=pipeline(undefined,{memory:nested,body:{system:declaration(nested),messages:[{role:'user',content:`${nested}/MEMORY.md ${root}/src ${nested}-other`} ]}});
 assert.equal(out.messages[0].content,`${virtual}/MEMORY.md ${workspace}/src ${workspace}/memory-other`);
 const response={content:[{type:'tool_use',input:{a:virtual+'/MEMORY.md',b:workspace+'/src'}}]};assert.deepEqual(onResponse(response,ctx).content[0].input,{a:nested+'/MEMORY.md',b:root+'/src'});
});
test('Windows memory roots with spaces and mixed separators normalize and restore',()=>{
 const memory='C:\\Users\\Alice\\Claude Data\\memory',cwd='D:\\Work\\demo';
 const {out,ctx,rejected}=pipeline(undefined,{cwd,memory,body:{system:declaration(memory),messages:[{role:'assistant',content:[{type:'tool_use',input:{path:'c:/users/alice/Claude Data/memory/MEMORY.md',project:'D:\\Work\\demo\\src\\main.ts'}}]}]}});
 assert.equal(rejected,undefined);assert.equal(out.messages[0].content[0].input.path,virtual+'/MEMORY.md');assert.equal(out.messages[0].content[0].input.project,workspace+'/src/main.ts');
 assert.equal(onResponse({content:[{type:'tool_use',input:{path:virtual+'/a'}}]},ctx).content[0].input.path,'C:/Users/Alice/Claude Data/memory/a');
});
test('multiple conflicting declarations and virtual path overlaps fail explicitly before consuming quota',()=>{
 assert.throws(()=>configuration({unifiedMemoryDir:workspace}),/overlap/);assert.throws(()=>configuration({unifiedMemoryDir:workspace+'/memory'}),/overlap/);assert.throws(()=>configuration({unifiedMemoryDir:'/'}),/absolute/);
 const hook=createHook(),bad=pipeline(hook,{options:{enabled:true,dailyNewSessions:1},body:{system:declaration(mem)+'\n'+declaration('/other/memory')}});assert.equal(bad.rejected.status,409);assert.equal(pipeline(hook,{options:{enabled:true,dailyNewSessions:1}}).rejected,undefined);
 const dir=mkdtempSync(join(tmpdir(),'memory-virtual-'));try{assert.equal(pipeline(undefined,{options:{unifiedMemoryDir:dir}}).rejected.status,503);}finally{rmSync(dir,{recursive:true,force:true});}
});
function stream(protocol,ctx){return (text,kind='text')=>{
 if(protocol==='anthropic'){
  if(kind==='text')return onEvent({type:'content_block_delta',index:0,delta:{type:'text_delta',text}},ctx).delta.text;
  return onEvent({type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:text}},ctx).delta.partial_json;
 }
 if(protocol==='chat')return kind==='text'?onEvent({choices:[{index:0,delta:{content:text}}]},ctx).choices[0].delta.content:onEvent({choices:[{index:0,delta:{tool_calls:[{index:0,function:{arguments:text}}]}}]},ctx).choices[0].delta.tool_calls[0].function.arguments;
 return onEvent({type:kind==='text'?'response.output_text.delta':'response.function_call_arguments.delta',item_id:kind,content_index:0,delta:text},ctx).delta;
};}
for(const protocol of ['anthropic','chat','responses'])test(`${protocol}: both mappings restore plain text and tool JSON at every split`,()=>{
 const text=`${workspace}/a ${virtual}/MEMORY.md ${virtual}。${workspace}`;
 const args=JSON.stringify({project:workspace+'/a',memory:virtual+'/MEMORY.md'});
 for(let split=1;split<Math.max(text.length,args.length);split++){
  const {ctx}=pipeline(undefined,{protocol});const send=stream(protocol,ctx);
  if(protocol==='anthropic')onEvent({type:'content_block_start',index:1,content_block:{type:'tool_use',input:{}}},ctx);
  assert.equal(send(text.slice(0,split))+send(text.slice(split)),`${root}/a ${mem}/MEMORY.md ${mem}。${root}`);
  assert.deepEqual(JSON.parse(send(args.slice(0,split),'tool')+send(args.slice(split),'tool')),{project:root+'/a',memory:mem+'/MEMORY.md'});
 }
 const {ctx}=pipeline(undefined,{protocol});assert.equal([...text].map(c=>stream(protocol,ctx)(c)).join(''),`${root}/a ${mem}/MEMORY.md ${mem}。${root}`);
});
test('Responses free text tool and final snapshots restore both roots across characters',()=>{
 const {ctx}=pipeline(undefined,{protocol:'responses'}),input=`*** Update File: ${virtual}/MEMORY.md\nread ${workspace}/a\n`;
 const out=[...input].map(delta=>onEvent({type:'response.custom_tool_call_input.delta',item_id:'patch',delta},ctx).delta).join('');assert.equal(out,`*** Update File: ${mem}/MEMORY.md\nread ${root}/a\n`);
 const item={type:'custom_tool_call',input};assert.equal(onResponse({output:[item]},ctx).output[0].input,out);
});

test('custom memory marker works, virtual roots cannot contain each other, ambiguous real roots reject',()=>{
 const v='/reserved_memory',ctx=pipeline(undefined,{options:{unifiedMemoryDir:v}}).ctx;
 assert.equal(onResponse({content:[{type:'text',text:v+'/MEMORY.md'}]},ctx).content[0].text,mem+'/MEMORY.md');
 assert.throws(()=>configuration({unifiedMemoryDir:workspace+'-memory'}),/overlap/);
 assert.equal(pipeline(undefined,{memory:root}).rejected.status,409);
});
test('multi-root prose supports escaped HTML and separate Windows paths with spaces',()=>{
 const r='/Users/alice/a&b <项目>',m='/Users/alice/Memory & Notes';
 const result=pipeline(undefined,{cwd:r,memory:m,body:{system:declaration(m),messages:[{role:'user',content:`${r.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}/a ${m}/MEMORY.md`}]}});
 assert.equal(result.out.messages[0].content,`${workspace}/a ${virtual}/MEMORY.md`);
 const wroot='D:\\My Work\\demo',wmemory='C:\\My Data\\memory';
 const w=pipeline(undefined,{cwd:wroot,memory:wmemory,body:{system:declaration(wmemory),messages:[{role:'user',content:`${wroot}\\src\\file ${wmemory}\\MEMORY.md`} ]}});
 assert.equal(w.out.messages[0].content,`${workspace}/src/file ${virtual}/MEMORY.md`);
});

test('shared suffixes of custom markers cannot hold back an already complete root',()=>{
 const {ctx}=pipeline(undefined,{options:{unifiedClientDir:'/a/b',unifiedMemoryDir:'/b/c'}}),send=stream('responses',ctx);
 assert.equal(send('/a/b/'),root);
 assert.equal(send('file /b/c/'),'/file '+mem);
 assert.equal(send('MEMORY.md'),'/MEMORY.md');
});

test('JSON replies and final protocol snapshots restore memory and project simultaneously',()=>{
 const {ctx}=pipeline();const args=JSON.stringify({path:virtual+'/MEMORY.md',project:workspace+'/src'});
 const expected={path:mem+'/MEMORY.md',project:root+'/src'};
 const chat={choices:[{message:{content:virtual,tool_calls:[{function:{arguments:args}}],function_call:{arguments:args}}}]};
 const c=onResponse(chat,ctx).choices[0].message;assert.equal(c.content,mem);assert.deepEqual(JSON.parse(c.tool_calls[0].function.arguments),expected);assert.deepEqual(JSON.parse(c.function_call.arguments),expected);
 const response={output:[{type:'function_call',arguments:args},{type:'message',content:[{type:'output_text',text:workspace+' '+virtual}]}]};
 for(const type of ['response.completed','response.incomplete','response.failed']){
  const r=onEvent({type,response},ctx).response;assert.deepEqual(JSON.parse(r.output[0].arguments),expected);assert.equal(r.output[1].content[0].text,root+' '+mem);
 }
 for(const type of ['response.output_item.added','response.output_item.done'])assert.deepEqual(JSON.parse(onEvent({type,item:response.output[0]},ctx).item.arguments),expected);
});
test('interleaved streams/clients restore the proper memory and project mapping',()=>{
 const hook=createHook(),a=pipeline(hook),b=pipeline(hook,{key:'b',cwd:'/b/project',memory:'/b/memory'});
 for(const protocol of ['anthropic','chat','responses']){
  const sa=stream(protocol,a.ctx),sb=stream(protocol,b.ctx);
  assert.equal(sa('/__client_'),'');assert.equal(sb('/__client_'),'');
  assert.equal(sb('memory__/MEMORY.md'),'/b/memory/MEMORY.md');
  assert.equal(sa('workspace__/a'),root+'/a');
  assert.equal(sa(virtual),mem);assert.equal(sb(workspace),'/b/project');
 }
});
test('repeated memory declarations normalize once; custom Windows casing matches existing map',()=>{
 const hook=createHook(),memory='C:\\Users\\Alice\\Memory';pipeline(hook,{memory});
 assert.equal(pipeline(hook,{memory:'c:/users/alice/memory'}).rejected,undefined);
 const same=pipeline(undefined,{memory:'c:/users/alice/memory',cwd:'C:\\Users\\Alice\\Memory'});assert.equal(same.rejected.status,409);
 const body={system:declaration(mem)+'\n'+declaration(mem),messages:[]};assert.equal(pipeline(undefined,{body}).rejected,undefined);
});

test('Responses string input can explicitly declare memory; long text restores both mappings consistently',()=>{
 const {out,ctx,rejected}=pipeline(undefined,{protocol:'responses',body:{input:declaration(mem)}});assert.equal(rejected,undefined);assert.equal(out.input,declaration(virtual));
 const text=Array.from({length:4000},(_,i)=>`${virtual}/m${i} ${workspace}/p${i}`).join(' ');
 assert.equal(onResponse({content:[{type:'text',text}]},ctx).content[0].text,text.split(virtual).join(mem).split(workspace).join(root));
});
