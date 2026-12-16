import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {configuration} from '../lib/config.mjs';
import {stripClientEnvironmentDetails} from '../lib/environment.mjs';
import {createHook} from '../hooks.mjs';
import {onRequest,onResponse,onEvent} from '../limit.middleware.mjs';
const fixtures=JSON.parse(readFileSync(new URL('./environment-vps-fixtures.json',import.meta.url),'utf8')).samples;
const env='# Environment\nYou have been invoked in the following environment:\n - Primary working directory: /client/root\n - Platform: win32\n - Shell: PowerShell\n - OS Version: Windows 11 Pro 10.0.26100\n - User name: alice\n';
const expected='# Environment\nYou have been invoked in the following environment:\n - Primary working directory: /client/root\n - Platform: win32\n - Shell: PowerShell\n';
function apply(body,changes={}){
 const options={enabled:false,normalizeClientPaths:false,stripClientTimezone:false,...changes};
 const ctx={options,state:{},reject:(s,m)=>assert.fail(`${s}: ${m}`)};
 const marked=createHook()(structuredClone(body),{session:'s',protocol:'anthropic',cwd:'/client/root',options});
 return {out:onRequest(marked,ctx),ctx};
}
for(const [i,f] of fixtures.entries())test(`VPS excerpt ${i+1}: ${f.batch} ${f.kind}`,()=>{
 const variants=[{system:[{type:'text',text:f.text}]},{messages:[{role:'system',content:f.text}]},{messages:[{role:'user',content:[{type:'text',text:f.text}]}]},{instructions:f.text,input:[]},{input:[{role:'developer',type:'message',content:[{type:'input_text',text:f.text}]}]}];
 for(const body of variants){
  const saved=structuredClone(body),want=JSON.parse(JSON.stringify(body).split(JSON.stringify(f.text).slice(1,-1)).join(JSON.stringify(f.expected).slice(1,-1)));
  assert.deepEqual(apply(body).out,want);assert.deepEqual(body,saved);
  assert.deepEqual(apply(body,{stripClientEnvironmentDetails:false}).out,body);
 }
});
test('config defaults and examples enable environment cleaning; explicit false and invalid types',()=>{
 assert.equal(configuration().stripClientEnvironmentDetails,true);
 assert.equal(configuration({stripClientEnvironmentDetails:false}).stripClientEnvironmentDetails,false);
 assert.throws(()=>configuration({stripClientEnvironmentDetails:'true'}),/booleans/);
 const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));assert.equal(pkg.magpie.options.stripClientEnvironmentDetails,true);
 assert.equal(apply({system:env}).out.system,expected);
});
test('only environment sections strip target lines; Platform, Shell, Git user, dates and other tasks remain',()=>{
 const text=`ordinary OS Version: Darwin 25.5.0\nUser name: ordinary\n${env}\nGit user: git-author\n# Task\nOS Version: an example\nUser name: task-author\n`;
 assert.equal(apply({system:text}).out.system,text.replace(env,expected));
 const tagged='<env>\r\nUser name: alice\r\nModel: model\r\nOS Version: Darwin 25.5.0\r\nPlatform: darwin\r\nShell: zsh\r\n</env>';
 assert.equal(apply({system:tagged}).out.system,'<env>\r\nModel: model\r\nPlatform: darwin\r\nShell: zsh\r\n</env>');
 const reminder=`<system-reminder>\n${env}</system-reminder>\nUser name: after reminder`;
 assert.equal(apply({messages:[{role:'user',content:reminder}]}).out.messages[0].content,reminder.replace(env,expected));
});
test('Windows Linux macOS versions, whitespace, repeated blocks and Environment update',()=>{
 for(const os of ['Windows 11 Pro 10.0.26100','Linux 5.14.0-3.0.3.kwai.x86_64','Darwin 25.5.0']){
  const text=`# Environment update\r\n\t- OS Version : ${os}\r\n\t- User name： alice\r\n - Platform: linux\r\n - Shell: bash`;
  assert.equal(apply({system:text}).out.system,'# Environment update\r\n - Platform: linux\r\n - Shell: bash');
 }
 for(const tag of ['env','environment_context','codex_apps_client_time_context']){
  const text=`<${tag}>\nOS Version: Linux 6.1\nUser name: alice\n</${tag}>`;
  assert.equal(apply({system:text+text}).out.system,`<${tag}>\n</${tag}><${tag}>\n</${tag}>`);
 }
});
test('tools, assistant history, metadata, signed thinking and responses never changed',()=>{
 const body={tools:[{description:env,input_schema:{description:env}}],metadata:{text:env},messages:[{role:'assistant',content:env},{role:'tool',content:env},{role:'user',content:[{type:'tool_use',input:{prompt:env}},{type:'tool_result',content:env},{type:'text',text:env,signature:'sig'},{type:'thinking',thinking:env,signature:'sig'},{type:'text',text:env,encrypted_content:'sealed'}]}],input:[{type:'function_call_output',output:env}]};
 assert.deepEqual(apply(body).out,body);
 const {ctx}=apply({system:env});const reply={content:[{type:'text',text:env}]};assert.deepEqual(onResponse(reply,ctx),reply);
 const event={type:'content_block_delta',index:0,delta:{type:'text_delta',text:env}};assert.deepEqual(onEvent(event,ctx),event);
});
test('compose independently with timezone removal and path mapping',()=>{
 const text=env+'<env>\nTimezone: Asia/Shanghai\nUser name: alice\n</env>';
 const {out}=apply({system:text},{enabled:true,normalizeClientPaths:true,stripClientTimezone:true});
 assert.equal(out.system,expected.replace('/client/root','/__client_workspace__')+'<env>\n</env>');
 assert.equal(apply({system:text},{stripClientEnvironmentDetails:false,stripClientTimezone:true}).out.system,env+'<env>\nUser name: alice\n</env>');
});

test('inline closing tags, next section, incomplete blocks and unrelated labels remain valid',()=>{
 assert.equal(apply({system:'<env>\nUser name: alice</env>'}).out.system,'<env>\n</env>');
 assert.equal(apply({system:'<env>\nOS Version: Darwin 25.5.0</env>'}).out.system,'<env>\n</env>');
 const text='<system-reminder data-role="additional-data">\n'+env+'</system-reminder>\nOS Version: task data';
 assert.equal(apply({system:text}).out.system,text.replace(env,expected));
 for(const text of ['OS Version: Windows 11','User name: alice','<env>\nUser name: alice','<env><environment_context>\nUser name: alice\n</env>','# Environment\nOS Version policy: keep\nUser names: keep\nGit user: keep'])assert.equal(apply({system:text}).out.system,text);
});
