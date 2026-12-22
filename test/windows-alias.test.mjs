import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHook} from '../hooks.mjs';
import {onRequest,onResponse,onEvent} from '../limit.middleware.mjs';
import {pathMapping,translateText} from '../lib/paths.mjs';
const P='/__client_workspace__',H='/__client_home__',M='/__client_memory__';
function run({hook=createHook(),cwd='I:\\AiWorkspace\\project',memory='C:\\Users\\Alice\\.claude\\projects\\demo\\memory',home='/c/Users/Alice',session='s',body,options={}}={}){
 const opts={enabled:false,...options};
 const raw=body??{system:`CWD: ${cwd}\n${memory?'You have a persistent file-based memory at `'+memory+'`.':''}`,safeguards:[{type:'dangerous_tool_use',classifier_context:{live_cwd:'/i/AiWorkspace/project/src',home_dir:home,rules:{allow:['Bash(cat:*)'],deny:['Artifact'],ask:[]}}}],messages:[{role:'user',content:'/c/Users/Alice/.codex/config /i/AiWorkspace/project/a'}]};
 let rejected;const ctx={options:opts,state:{},reject:(status,message)=>{rejected={status,message}}};
 const marked=hook(structuredClone(raw),{cwd,session,key:{id:'k'},agent:'claude',protocol:'anthropic',options:opts});
 return {out:onRequest(marked,ctx),ctx,rejected};
}
test('Windows drive roots accept matching shell aliases without HOME conflict',()=>{
 const {out,ctx,rejected}=run();assert.equal(rejected,undefined);assert.equal(ctx.state.homeConflict,false);
 const c=out.safeguards[0].classifier_context;
 assert.equal(c.live_cwd,P+'/src');assert.equal(c.home_dir,H);assert.equal(out.messages[0].content,H+'/.codex/config '+P+'/a');
 assert.deepEqual(c.rules,{allow:['Bash(cat:*)'],deny:['Artifact'],ask:[]});
 assert.ok(out.system.includes(M));
 assert.equal(onResponse({content:[{type:'tool_use',input:{home:H+'/a',project:P+'/a'}}]},ctx).content[0].input.home,'C:/Users/Alice/a');
});
test('Windows evidence survives subsequent shell cwd, HOME and memory declarations; parent/sibling rules stay',()=>{
 const hook=createHook();run({hook});
 const next=run({hook,cwd:'/i/aiworkspace/PROJECT/src',memory:'/c/users/ALICE/.claude/projects/demo/memory',home:'c:\\users\\ALICE'});
 assert.equal(next.rejected,undefined);assert.equal(next.ctx.state.homeConflict,false);assert.equal(next.out.safeguards[0].classifier_context.home_dir,H);
 assert.equal(next.out.system.split('\n')[0],'CWD: '+P+'/src');
 assert.equal(run({hook,cwd:'/i/AiWorkspace',memory:'',home:'/c/Users/Alice'}).rejected.status,409);
 assert.equal(run({hook,cwd:'/i/AiWorkspace/other',memory:'',home:'/c/Users/Alice'}).rejected.status,409);
 const missing=run({hook,cwd:'',memory:'',home:'/c/Users/Alice'});assert.equal(missing.rejected,undefined);assert.equal(missing.out.messages[0].content,H+'/.codex/config '+P+'/a');
});
test('Linux shell-shaped folders remain POSIX without same-drive evidence; genuine identity conflicts stay',()=>{
 const map=pathMapping('/c/Users/Alice',H);
 assert.equal(translateText('C:/Users/Alice/a /C/users/alice/a /c/Users/Alice/a',map),'C:/Users/Alice/a /C/users/alice/a '+H+'/a');
 const posix=run({cwd:'/i/AiWorkspace/project',memory:'',home:'/c/Users/Alice'});
 assert.equal(posix.ctx.state.pathMapping.windows,false);assert.equal(onResponse({content:[{type:'text',text:H+'/a'}]},posix.ctx).content[0].text,'/c/Users/Alice/a');
 const unrelated=run({cwd:'D:/project',memory:'',home:'/c/Users/Alice'});assert.equal(onResponse({content:[{type:'text',text:H+'/a'}]},unrelated.ctx).content[0].text,'/c/Users/Alice/a');
 assert.equal(run({home:'/c/Users/Bob'}).ctx.state.homeConflict,true);
 assert.equal(run({home:'/d/Users/Alice'}).ctx.state.homeConflict,true);
 const map2=pathMapping('C:/Users/Alice',H);
 assert.equal(translateText('/c/Users/Alice2/a /d/Users/Alice/a /prefix/c/Users/Alice/a',map2),'/c/Users/Alice2/a /d/Users/Alice/a /prefix/c/Users/Alice/a');
});
test('a later explicit matching drive reconciles saved shell roots without changing their location',()=>{
 const hook=createHook();
 const first=run({hook,cwd:'/i/AiWorkspace/project',memory:'',home:'/c/Users/Alice'});
 assert.equal(first.rejected,undefined);
 const second=run({hook});assert.equal(second.rejected,undefined);assert.equal(second.ctx.state.homeConflict,false);
 assert.equal(second.out.safeguards[0].classifier_context.home_dir,H);
 assert.equal(onResponse({content:[{type:'text',text:P+'/a '+H+'/a'}]},second.ctx).content[0].text,'I:/AiWorkspace/project/a C:/Users/Alice/a');
});
test('single and multiple mappings replace every Windows root in one original text pass',()=>{
 const root='F:\\CODEX files\\project\\ReportAssistant',map=pathMapping(root,P),slash=root.replaceAll('\\','/');
 const text=`[a](${root}\\build\\a.sql) and [b](${root}\\build\\b.sql)`;
 assert.equal(translateText(text,map),`[a](${P}/build/a.sql) and [b](${P}/build/b.sql)`);
 const was=`Primary working directory: ${root}\\sub dir (was ${root})`;
 assert.equal(translateText(was,map),`Primary working directory: ${P}/sub dir (was ${P})`);
 const mixed=`${root}\\one ${slash}/two /f/CODEX files/project/ReportAssistant/three`;
 assert.equal(translateText(mixed,map),`${P}/one ${P}/two ${P}/three`);
 const multi={...map,additional:[pathMapping('C:/Users/Alice',H)]};
 assert.equal(translateText(`${root}\\one /c/Users/Alice/a ${slash}/two`,multi),`${P}/one ${H}/a ${P}/two`);
 assert.equal(translateText(translateText(mixed,map),map),translateText(mixed,map));
});
test('Windows aliases retain protected content and longest-root priority',()=>{
 const {out,rejected}=run({body:{system:'You have a persistent file-based memory at `C:/Users/Alice/.claude/projects/demo/memory`.',tools:[{name:'read',description:'/c/Users/Alice/.claude/projects/demo/memory/MEMORY.md',input_schema:{enum:['/c/Users/Alice/a'],description:'/c/Users/Alice/a'}}],messages:[{role:'user',content:'/c/Users/Alice/.claude/projects/demo/memory/MEMORY.md /c/Users/Alice/a https://host/c/Users/Alice/a'},{role:'assistant',content:[{type:'thinking',thinking:'/c/Users/Alice/a',signature:'sig'}]}]}});
 assert.equal(rejected,undefined);assert.equal(out.tools[0].description,M+'/MEMORY.md');assert.deepEqual(out.tools[0].input_schema.enum,['/c/Users/Alice/a']);
 assert.equal(out.messages[0].content,M+'/MEMORY.md '+H+'/a https://host/c/Users/Alice/a');assert.equal(out.messages[1].content[0].thinking,'/c/Users/Alice/a');
});
for(const protocol of ['anthropic','chat','responses'])test(`${protocol}: alias input preserves canonical JSON and SSE tool restoration`,()=>{
 const text=H+'/中文 文件 '+P+'/src/a',expected='C:/Users/Alice/中文 文件 I:/AiWorkspace/project/src/a';
 const args=JSON.stringify({home:H+'/a',project:P+'/b',memory:M+'/MEMORY.md'});
 for(let split=1;split<args.length;split++){
  const {ctx}=run();
  if(protocol==='anthropic')onEvent({type:'content_block_start',index:1,content_block:{type:'tool_use',input:{}}},ctx);
  const send=(delta,tool=false)=>{
   if(protocol==='anthropic'){const e=onEvent({type:'content_block_delta',index:tool?1:0,delta:tool?{type:'input_json_delta',partial_json:delta}:{type:'text_delta',text:delta}},ctx);return e.delta[tool?'partial_json':'text'];}
   if(protocol==='chat'){const e=onEvent({choices:[{index:0,delta:tool?{tool_calls:[{index:0,function:{arguments:delta}}]}:{content:delta}}]},ctx).choices[0].delta;return tool?e.tool_calls[0].function.arguments:e.content;}
   return onEvent({type:tool?'response.function_call_arguments.delta':'response.output_text.delta',item_id:tool?'call':'text',content_index:0,delta},ctx).delta;
  };
  assert.equal(send(text.slice(0,split))+send(text.slice(split)),expected);
  assert.deepEqual(JSON.parse(send(args.slice(0,split),true)+send(args.slice(split),true)),{home:'C:/Users/Alice/a',project:'I:/AiWorkspace/project/b',memory:'C:/Users/Alice/.claude/projects/demo/memory/MEMORY.md'});
 }
});
