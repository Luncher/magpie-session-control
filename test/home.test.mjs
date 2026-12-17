import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {configuration} from '../lib/config.mjs';
import {homeFromMemory} from '../lib/memory.mjs';
import {createHook} from '../hooks.mjs';
import {onRequest,onResponse,onEvent} from '../limit.middleware.mjs';
const fixtures=JSON.parse(readFileSync(new URL('./home-vps-fixtures.json',import.meta.url),'utf8')).samples;
const virtual={project:'/__client_workspace__',memory:'/__client_memory__',home:'/__client_home__'};
const root='/Users/alice/project',mem='/Users/alice/.claude/projects/-Users-alice-project/memory',home='/Users/alice';
const declaration=memory=>`# Memory\nYou have a persistent file-based memory at \`${memory}/\`.`;
function pipeline({hook=createHook(),cwd=root,memory=mem,body,options={},session='s',key='k',protocol='anthropic'}={}){
 const opts={enabled:false,normalizeClientPaths:true,...options};
 const raw=body??{system:`CWD: ${cwd}\n${memory?declaration(memory):''}`,messages:[]};
 const marked=hook(structuredClone(raw),{cwd,session,key:{id:key},agent:'claude',protocol,options:opts});
 let rejected;const ctx={state:{},options:opts,reject:(status,message)=>{rejected={status,message};}};
 return {out:onRequest(marked,ctx),ctx,rejected};
}
for(const [i,f] of fixtures.entries())test(`VPS home ${i+1}: ${f.batch} ${f.kind}`,()=>{
 assert.equal(homeFromMemory(f.memory),f.home);
 const normalized=f.memory.replace(/\\/g,'/').replace(/\/+$/,'');
 const body={system:f.declaration,messages:[{role:'user',content:`Read ${f.home}/.codex/config.toml and ${normalized}/MEMORY.md`}]};
 const {out,ctx,rejected}=pipeline({cwd:f.cwd,memory:f.memory,body});assert.equal(rejected,undefined);
 assert.ok(out.system.includes(virtual.memory));assert.equal(out.messages[0].content,`Read ${virtual.home}/.codex/config.toml and ${virtual.memory}/MEMORY.md`);
 const reply={content:[{type:'tool_use',input:{config:virtual.home+'/.codex/config.toml',memory:virtual.memory+'/MEMORY.md'}}]};
 assert.deepEqual(onResponse(reply,ctx).content[0].input,{config:f.home+'/.codex/config.toml',memory:normalized+'/MEMORY.md'});
});
test('HOME comes only from memory, never cwd, prose or encoded project name',()=>{
 for(const memory of ['/custom/claude/memory','/workspace/Users/alice/memory','/Users/alice/.claude-backup/memory','/Users/alice/abc.claude/memory','/Users/alice/.CLAUDE/memory','/.claude/memory','C:/.claude/memory','relative/.claude/memory','/Users/../.claude/memory','/home/./.claude/memory',''])assert.equal(homeFromMemory(memory),'');
 const noMemory=pipeline({memory:'',body:{system:`CWD: ${root}`,messages:[{role:'user',content:home+'/.codex/config.toml'}]}});
 assert.equal(noMemory.out.messages[0].content,home+'/.codex/config.toml');
 assert.equal(homeFromMemory('/home/bob/.claude/projects/-root-Users-alice/memory'),'/home/bob');
 const {out}=pipeline({cwd:'/root/project',memory:'/home/bob/.claude/projects/-root-project/memory',body:{system:declaration('/home/bob/.claude/projects/-root-project/memory'),messages:[{role:'user',content:'/home/bob/.codex/config /root/project/a /root/.ssh/config'}]}});
 assert.equal(out.messages[0].content,`${virtual.home}/.codex/config ${virtual.project}/a /root/.ssh/config`);
});
test('HOME is the absolute prefix before the first complete .claude segment, including custom locations',()=>{
 for(const [memory,expected] of [
  ['/custom/alice/.claude/projects/demo/memory','/custom/alice'],
  ['/data/config/.claude/projects/demo/memory','/data/config'],
  ['/Users/Shared/.claude/memory','/Users/Shared'],
  ['C:/Users/Public/.claude/memory','C:/Users/Public'],
  ['/home/alice/.claude-backup/config/.claude/memory','/home/alice/.claude-backup/config'],
  ['/home/alice/.claude/projects/demo/.claude/memory','/home/alice'],
  ['/home/alice/.claude','/home/alice'],
  ['E:\\Custom Home\\用户\\.CLAUDE\\projects\\demo\\memory','E:/Custom Home/用户'],
  ['E:\\\\Custom Home/用户\\.claude/memory','E:/Custom Home/用户'],
 ])assert.equal(homeFromMemory(memory),expected,memory);
 const memory='/custom/alice/.claude/projects/demo/memory',hook=createHook();
 const first=pipeline({hook,cwd:'/work/project',memory,body:{system:declaration(memory),messages:[{role:'user',content:'/custom/alice/.codex/config.toml'}]}});
 assert.equal(first.out.messages[0].content,virtual.home+'/.codex/config.toml');
 const next=pipeline({hook,cwd:'',memory:'',body:{messages:[{role:'user',content:'/custom/alice/.codex/config.toml'}]}});
 assert.equal(next.out.messages[0].content,virtual.home+'/.codex/config.toml');
 assert.equal(onResponse({content:[{type:'text',text:virtual.home+'/.codex/config.toml'}]},next.ctx).content[0].text,'/custom/alice/.codex/config.toml');
 const absent=pipeline({memory:'/Users/alice/Claude Data/memory',body:{system:declaration('/Users/alice/Claude Data/memory'),messages:[{role:'user',content:home+'/.codex/config.toml'}]}});
 assert.equal(absent.out.messages[0].content,home+'/.codex/config.toml');
});
test('project, memory and HOME longest match priority and nested roots do not cascade',()=>{
 for(const memory of [mem,root+'/.claude/memory']){
  const currentHome=homeFromMemory(memory);
  const body={system:declaration(memory),messages:[{role:'user',content:`${root}/a ${memory}/MEMORY.md ${home}/.codex/config ${home}2/a`}]};
  const {out,ctx}=pipeline({memory,body});
  assert.equal(out.messages[0].content,`${virtual.project}/a ${virtual.memory}/MEMORY.md ${currentHome===root ? home : virtual.home}/.codex/config ${home}2/a`);
  const text=`${virtual.memory}/MEMORY.md ${virtual.home}/.codex/config ${virtual.project}/a`;
  assert.equal(onResponse({content:[{type:'text',text}]},ctx).content[0].text,`${memory}/MEMORY.md ${currentHome===root ? virtual.home : home}/.codex/config ${root}/a`);
 }
 const {out}=pipeline({cwd:home,body:{system:declaration(mem),messages:[{role:'user',content:home+'/.codex/config'}]}});
 assert.equal(out.messages[0].content,virtual.project+'/.codex/config');
});
test('custom markers, conflicts, nonexistent virtual HOME and rejected calls do not spend quota',()=>{
 for(const unifiedHomeDir of [virtual.project,virtual.memory+'/home',virtual.project+'-home','/'])assert.throws(()=>configuration({unifiedHomeDir}));
 const {ctx}=pipeline({options:{unifiedClientDir:'/__clite__',unifiedMemoryDir:'/__memoryc__',unifiedHomeDir:'/__homec__'}});
 assert.equal(onResponse({content:[{type:'text',text:'/__homec__/.codex/config'}]},ctx).content[0].text,home+'/.codex/config');
 const dir=mkdtempSync(join(tmpdir(),'home-virtual-'));try{
  const hook=createHook();assert.equal(pipeline({hook,options:{enabled:true,dailyNewSessions:1,unifiedHomeDir:dir}}).rejected.status,503);
  assert.equal(pipeline({hook,options:{enabled:true,dailyNewSessions:1}}).rejected,undefined);
 }finally{rmSync(dir,{recursive:true,force:true});}
 const ambiguous=pipeline({body:{system:declaration(mem)+'\n'+declaration('/Users/bob/.claude/memory')}});assert.equal(ambiguous.rejected.status,409);
});
test('HOME mapping persists with memory state and is isolated by sessions, keys and untracked requests',()=>{
 const hook=createHook(),a=pipeline({hook}),b=pipeline({hook,key:'b',cwd:'/Users/bob/project',memory:'/Users/bob/.claude/memory'});
 const next=pipeline({hook,cwd:'',memory:'',body:{messages:[{role:'user',content:home+'/.codex/config'}]}});assert.equal(next.out.messages[0].content,virtual.home+'/.codex/config');
 const reply={content:[{type:'text',text:virtual.home+'/.codex/config'}]};
 assert.equal(onResponse(reply,a.ctx).content[0].text,home+'/.codex/config');assert.equal(onResponse(reply,b.ctx).content[0].text,'/Users/bob/.codex/config');
 const untracked=pipeline({hook,session:'',options:{rejectMissingSession:false}});assert.equal(untracked.rejected,undefined);
 assert.equal(pipeline({hook,session:'',cwd:'',memory:''}).ctx.state.pathMapping,null);
 assert.equal(pipeline({hook,session:'fresh',cwd:'',memory:''}).ctx.state.pathMapping,null);
});
test('request coverage includes prose and tools while IDs, signed, URLs and schema enums stay unchanged',()=>{
 const path=home+'/.codex/config.toml';const body={system:declaration(mem),tools:[{name:'read',description:path,input_schema:{description:path,enum:[path]}}],messages:[{role:'user',content:path},{role:'assistant',content:[{type:'tool_use',id:path,input:{path}},{type:'thinking',thinking:path,signature:'sig'}]},{role:'user',content:[{type:'tool_result',content:path}]}],url:'https://example.test'+path};
 const {out}=pipeline({body});assert.equal(out.messages[0].content,virtual.home+'/.codex/config.toml');assert.equal(out.messages[1].content[0].input.path,virtual.home+'/.codex/config.toml');assert.equal(out.messages[2].content[0].content,virtual.home+'/.codex/config.toml');
 assert.equal(out.messages[1].content[0].id,path);assert.equal(out.messages[1].content[1].thinking,path);assert.deepEqual(out.tools[0].input_schema.enum,[path]);assert.equal(out.url,body.url);assert.equal(out.tools[0].description,virtual.home+'/.codex/config.toml');
});
function sender(protocol,ctx,kind='text',id=0){return text=>{
 if(protocol==='anthropic')return kind==='text'?onEvent({type:'content_block_delta',index:id,delta:{type:'text_delta',text}},ctx).delta.text:onEvent({type:'content_block_delta',index:id,delta:{type:'input_json_delta',partial_json:text}},ctx).delta.partial_json;
 if(protocol==='chat')return kind==='text'?onEvent({choices:[{index:id,delta:{content:text}}]},ctx).choices[0].delta.content:onEvent({choices:[{index:id,delta:{tool_calls:[{index:0,function:{arguments:text}}]}}]},ctx).choices[0].delta.tool_calls[0].function.arguments;
 return onEvent({type:kind==='text'?'response.output_text.delta':'response.function_call_arguments.delta',item_id:String(id),content_index:0,delta:text},ctx).delta;
};}
for(const protocol of ['anthropic','chat','responses'])test(`${protocol}: three roots restore at every split, whole JSON and mixed interleaved streams`,()=>{
 const text=`${virtual.home}/.codex/a ${virtual.memory}/MEMORY.md ${virtual.project}/src`;
 const want=`${home}/.codex/a ${mem}/MEMORY.md ${root}/src`;
 const args=JSON.stringify({home:virtual.home+'/.codex/a',memory:virtual.memory+'/MEMORY.md',project:virtual.project+'/src'});
 const expected={home:home+'/.codex/a',memory:mem+'/MEMORY.md',project:root+'/src'};
 for(let split=1;split<Math.max(text.length,args.length);split++){
  const {ctx}=pipeline({protocol});const send=sender(protocol,ctx),tool=sender(protocol,ctx,'tool',1);
  if(protocol==='anthropic')onEvent({type:'content_block_start',index:1,content_block:{type:'tool_use',input:{}}},ctx);
  assert.equal(send(text.slice(0,split))+send(text.slice(split)),want);
  assert.deepEqual(JSON.parse(tool(args.slice(0,split))+tool(args.slice(split))),expected);
 }
 const {ctx}=pipeline({protocol});assert.equal([...text].map(c=>sender(protocol,ctx)(c)).join(''),want);
 const another=pipeline({protocol,cwd:'/Users/bob/project',memory:'/Users/bob/.claude/memory'}).ctx;
 assert.equal(sender(protocol,ctx)('/__client_'),'');assert.equal(sender(protocol,another)('/__client_'),'');
 assert.equal(sender(protocol,another)('home__/a'),'/Users/bob/a');assert.equal(sender(protocol,ctx)('home__/a'),home+'/a');
 const body=protocol==='anthropic'?{content:[{type:'tool_use',input:JSON.parse(args)}]}:protocol==='chat'?{choices:[{message:{tool_calls:[{function:{arguments:args}}]}}]}:{output:[{type:'function_call',arguments:args}]};
 const result=onResponse(body,ctx);const output=protocol==='anthropic'?result.content[0].input:JSON.parse(protocol==='chat'?result.choices[0].message.tool_calls[0].function.arguments:result.output[0].arguments);assert.deepEqual(output,expected);
});
test('Responses custom tool input restores all three aliases and final snapshots',()=>{
 const {ctx}=pipeline(),text=`*** Update File: ${virtual.home}/.codex/config\n${virtual.memory}/MEMORY.md\n${virtual.project}/a\n`;
 const want=`*** Update File: ${home}/.codex/config\n${mem}/MEMORY.md\n${root}/a\n`;
 assert.equal([...text].map(delta=>onEvent({type:'response.custom_tool_call_input.delta',item_id:'patch',delta},ctx).delta).join(''),want);
 for(const type of ['response.completed','response.incomplete','response.failed'])assert.equal(onEvent({type,response:{output:[{type:'custom_tool_call',input:text}]}},ctx).response.output[0].input,want);
});

test('Windows HOME matches case, repeated/mixed separators and spaces, with no cross-map cascades',()=>{
 const cwd='D:\\Work Files\\demo',memory='C:\\Users\\Alice\\.claude\\projects\\Claude Data\\memory';
 const body={system:declaration(memory),messages:[{role:'user',content:'c:\\\\users\\ALICE\\.codex\\config.toml "C:/Users/Alice/.claude/projects/Claude Data/memory/MEMORY.md" D:\\Work Files\\demo\\a'}]};
 const {out,ctx,rejected}=pipeline({cwd,memory,body});assert.equal(rejected,undefined);
 assert.equal(out.messages[0].content,`${virtual.home}/.codex/config.toml "${virtual.memory}/MEMORY.md" ${virtual.project}/a`);
 const json={content:[{type:'tool_use',input:{a:virtual.home+'/Documents/My Files/a',b:virtual.memory+'/MEMORY.md',c:virtual.project+'/a'}}]};
 assert.deepEqual(onResponse(json,ctx).content[0].input,{a:'C:/Users/Alice/Documents/My Files/a',b:'C:/Users/Alice/.claude/projects/Claude Data/memory/MEMORY.md',c:'D:/Work Files/demo/a'});
});
test('memory-only HOME supports Unicode, custom markers and no cwd; longest match remains stable',()=>{
 const memory='/Users/测试/.claude/projects/demo/memory';
 const {out,ctx,rejected}=pipeline({cwd:'',memory,options:{unifiedHomeDir:'/___h___',unifiedMemoryDir:'/___m___',unifiedClientDir:'/___p___'},body:{system:declaration(memory),messages:[{role:'user',content:'/Users/测试/.codex/a '+memory+'/MEMORY.md'}]}});
 assert.equal(rejected,undefined);assert.equal(out.messages[0].content,'/___h___/.codex/a /___m___/MEMORY.md');
 const args=JSON.stringify({home:'/___h___/.codex/a',memory:'/___m___/MEMORY.md'});
 const send=sender('responses',ctx,'tool');assert.deepEqual(JSON.parse([...args].map(c=>send(c)).join('')),{home:'/Users/测试/.codex/a',memory:memory+'/MEMORY.md'});
});
