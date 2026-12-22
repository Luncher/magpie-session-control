import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHook} from '../hooks.mjs';
import {onRequest,onResponse,onEvent} from '../limit.middleware.mjs';
import {safeguardHomes} from '../lib/memory.mjs';
const H='/__client_home__',P='/__client_workspace__';
const guards=home=>[{type:'dangerous_tool_use',classifier_context:{home_dir:home,live_cwd:'/work/project',rules:{allow:['read'],deny:['erase']}}}];
function pipeline({hook=createHook(),home='/Users/alice',session='a',key='k',agent='claude',cwd='/work/project',body,options={}}={}){
 const opts={enabled:false,...options};
 const raw=body??{safeguards:guards(home),messages:[{role:'user',content:home+'/.codex/config.toml'}]};
 const marked=hook(structuredClone(raw),{session,key:{id:key},agent,cwd,protocol:'anthropic',options:opts});
 let rejected;const ctx={state:{},options:opts,reject:(status,message)=>{rejected={status,message};}};
 return {out:onRequest(marked,ctx),ctx,rejected};
}
test('explicit current safety HOME is normalized without memory, while permission rules stay intact',()=>{
 const {out,ctx,rejected}=pipeline();assert.equal(rejected,undefined);
 assert.equal(out.safeguards[0].classifier_context.home_dir,H);
 assert.equal(out.messages[0].content,H+'/.codex/config.toml');
 assert.deepEqual(out.safeguards[0].classifier_context.rules,{allow:['read'],deny:['erase']});
 assert.equal(ctx.state.homeConflict,false);
 assert.equal(onResponse({content:[{type:'tool_use',input:{path:H+'/.codex/config.toml'}}]},ctx).content[0].input.path,'/Users/alice/.codex/config.toml');
});
test('only top-level current HOME is used; invalid, root, virtual and historical paths are ignored',()=>{
 for(const home of [null,{},[],42,'','relative','/','C:\\','/Users/a/../b','/Users/./a','/a\tb','//host/share','/__client_home__','/__client_home__/a','/__client_workspace__','/__client_memory__/a']){
  const {out,ctx,rejected}=pipeline({home,body:{safeguards:guards(home),messages:[{role:'user',content:'/Users/alice/a'}]}});
  assert.equal(rejected,undefined);assert.equal(ctx.state.pathMapping.source,'/work/project');assert.equal(ctx.state.pathMapping.additional,undefined,JSON.stringify(home));
  assert.equal(out.messages[0].content,'/Users/alice/a');
 }
 assert.deepEqual(safeguardHomes({safeguards:guards('C:\\Users\\Alice').concat(guards('c:/users/ALICE/'))}),['C:/Users/Alice']);
 const body={safeguards:[{classifier_context:{prior_turn_context:[{context:{home_dir:'/Users/alice'}}]}}],messages:[{role:'user',content:'home_dir: /Users/alice'}],tools:[{description:'home_dir: /Users/alice'}]};
 assert.deepEqual(safeguardHomes(body),[]);
});
test('explicit HOME persists independently, remains isolated, and untracked or rejected requests do not save it',()=>{
 const hook=createHook();const a=pipeline({hook});
 const next=pipeline({hook,cwd:'',body:{messages:[{role:'user',content:'/Users/alice/a'}]}});
 assert.equal(next.out.messages[0].content,H+'/a');
 for(const variation of [{session:'b'},{key:'other'},{agent:'other'}]){
  const r=pipeline({hook,...variation,body:{messages:[{role:'user',content:'/Users/alice/a'}]}});assert.equal(r.out.messages[0].content,'/Users/alice/a');
 }
 const b=pipeline({hook,session:'b',home:'/Users/bob'});const reply={content:[{type:'text',text:H+'/a'}]};
 assert.equal(onResponse(reply,a.ctx).content[0].text,'/Users/alice/a');assert.equal(onResponse(reply,b.ctx).content[0].text,'/Users/bob/a');
 pipeline({hook,session:'',options:{rejectMissingSession:false}});
 assert.equal(pipeline({hook,session:'',cwd:'',body:{messages:[]}}).ctx.state.pathMapping,null);
 const limited=createHook();pipeline({hook:limited,options:{enabled:true,dailyNewSessions:0}});
 assert.equal(pipeline({hook:limited,body:{messages:[{role:'user',content:'/Users/alice/a'}]}}).out.messages[0].content,'/Users/alice/a');
});
test('conflicts never choose or overwrite a HOME and do not introduce a rejection',()=>{
 const memory='/Users/alice/.claude/projects/demo/memory';
 const declaration=`You have a persistent file-based memory at \`${memory}/\`.`;
 for(const body of [
  {system:declaration,safeguards:guards('/Users/bob')},
  {safeguards:guards('/Users/alice').concat(guards('/Users/bob'))},
 ]){
  const {ctx,rejected,out}=pipeline({body});assert.equal(rejected,undefined);assert.equal(ctx.state.homeConflict,true);
  assert.ok(!JSON.stringify(out.safeguards).includes(H));
 }
 const hook=createHook();pipeline({hook});
 const r=pipeline({hook,home:'/Users/bob',body:{safeguards:guards('/Users/bob'),messages:[{role:'user',content:'/Users/alice/a /Users/bob/a'}]}});
 assert.equal(r.rejected,undefined);assert.equal(r.ctx.state.homeConflict,true);assert.equal(r.out.messages[0].content,H+'/a /Users/bob/a');
 const later=pipeline({hook,body:{system:'You have a persistent file-based memory at `/Users/bob/.claude/memory/`.',messages:[{role:'user',content:'/Users/alice/a /Users/bob/a'}]}});
 assert.equal(later.rejected,undefined);assert.equal(later.ctx.state.homeConflict,true);assert.equal(later.out.messages[0].content,H+'/a /Users/bob/a');
});
test('matching memory may arrive later, equivalent project roots deduplicate, and no-cwd HOME works',()=>{
 const hook=createHook();pipeline({hook,cwd:'/Users/alice/project'});
 const r=pipeline({hook,cwd:'/Users/alice/project/src',body:{system:'You have a persistent file-based memory at `/Users/alice/.claude/memory/`.',safeguards:guards('/Users/alice')}});
 assert.equal(r.rejected,undefined);assert.equal(r.ctx.state.homeConflict,false);assert.equal(r.out.safeguards[0].classifier_context.home_dir,H);
 const same=pipeline({cwd:'/Users/alice'});assert.equal(same.out.safeguards[0].classifier_context.home_dir,P);
 const only=pipeline({cwd:''});assert.equal(only.ctx.state.pathMapping.source,'/Users/alice');assert.equal(only.out.messages[0].content,H+'/.codex/config.toml');
 assert.equal(pipeline({options:{normalizeClientPaths:false}}).out.safeguards[0].classifier_context.home_dir,'/Users/alice');
});
test('fallback respects nonexistent virtual HOME and quota checks',()=>{
 const dir=mkdtempSync(join(tmpdir(),'fallback-home-'));try{
  const hook=createHook(),options={enabled:true,dailyNewSessions:1};
  assert.equal(pipeline({hook,options:{...options,unifiedHomeDir:dir}}).rejected.status,503);
  assert.equal(pipeline({hook,options}).rejected,undefined);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
for(const protocol of ['anthropic','chat','responses'])test(`${protocol}: fallback HOME restores text and tool JSON at every stream split`,()=>{
 for(const home of ['/Users/alice','C:\\Users\\测试 用户']){
  const real=home.replaceAll('\\','/'),text=H+'/.codex/a',args=JSON.stringify({path:text});
  for(let split=1;split<args.length;split++){
   const {ctx}=pipeline({cwd:'',home});
   function send(delta,tool=false){
    if(protocol==='anthropic')return onEvent({type:'content_block_delta',index:tool?1:0,delta:tool?{type:'input_json_delta',partial_json:delta}:{type:'text_delta',text:delta}},ctx).delta[tool?'partial_json':'text'];
    if(protocol==='chat'){const d=tool?{tool_calls:[{index:0,function:{arguments:delta}}]}:{content:delta};const out=onEvent({choices:[{index:0,delta:d}]},ctx).choices[0].delta;return tool?out.tool_calls[0].function.arguments:out.content;}
    return onEvent({type:tool?'response.function_call_arguments.delta':'response.output_text.delta',item_id:tool?'tool':'text',content_index:0,delta},ctx).delta;
   }
   if(protocol==='anthropic')onEvent({type:'content_block_start',index:1,content_block:{type:'tool_use',input:{}}},ctx);
   assert.equal(send(text.slice(0,split))+send(text.slice(split)),real+'/.codex/a');
   assert.deepEqual(JSON.parse(send(args.slice(0,split),true)+send(args.slice(split),true)),{path:real+'/.codex/a'});
  }
 }
});
const fixtures=JSON.parse(readFileSync(new URL('./safeguard-home-vps-fixtures.json',import.meta.url),'utf8'));
for(const fixture of fixtures)test(`VPS subagent ${fixture.host}: actual current HOME without memory`,()=>{
 const body={system:fixture.system,messages:[],safeguards:fixture.safeguards};
 const {out,rejected,ctx}=pipeline({cwd:fixture.cwd,body});assert.equal(rejected,undefined);
 assert.equal(out.safeguards[0].classifier_context.home_dir,H);assert.equal(ctx.state.homeConflict,false);
 assert.equal(out.safeguards[0].classifier_context.live_cwd,P);
});
