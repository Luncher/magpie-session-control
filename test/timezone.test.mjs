import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stripClientTimezone} from '../lib/timezone.mjs';
import {configuration} from '../lib/config.mjs';
import {createHook} from '../hooks.mjs';
import {onRequest,onResponse,onEvent} from '../limit.middleware.mjs';
const zone='Asia/Shanghai';
const env=`<env>\nTimezone: ${zone}\nToday's date: 2026-12-16\n</env>`;
const cleaned="<env>\nToday's date: 2026-12-16\n</env>";
function apply(body,options={}) {
 const opts={enabled:false,normalizeClientPaths:false,stripClientTimezone:true,...options};
 const marked=createHook()(structuredClone(body),{session:'s',protocol:'anthropic',cwd:'/client/root',options:opts});
 const ctx={state:{},options:opts,reject:(s,m)=>assert.fail(`${s}: ${m}`)};
 return {out:onRequest(marked,ctx),ctx};
}
test('timezone stripping defaults on, validates boolean, works with quota/path toggles off',()=>{
 assert.equal(configuration().stripClientTimezone,true);
 assert.throws(()=>configuration({stripClientTimezone:'true'}),/booleans/);
 const body={system:env,messages:[]};
 assert.deepEqual(apply(body,{stripClientTimezone:false}).out,body);
 assert.equal(apply(body).out.system,cleaned);
});
test('all three online environment forms strip declarations without changing adjacent context',()=>{
 const text=`任务按 ${zone} 统计。\n${env}\n<environment_context>\n  <cwd>/client/root</cwd>\n  <current_date>2026-12-16</current_date>\n  <timezone>America/New_York</timezone>\n</environment_context>\n<codex_apps_client_time_context><timezone>Etc/UTC</timezone><current_date>2026-12-16</current_date></codex_apps_client_time_context>\n时区：${zone}`;
 const body={system:[{type:'text',text}]},saved=structuredClone(body);
 const out=stripClientTimezone(body).system[0].text;
 assert.equal(out,text.replace(env,cleaned).replace('  <timezone>America/New_York</timezone>\n','').replace('<timezone>Etc/UTC</timezone>','').replace('时区：Asia/Shanghai','').replace('  <current_date>2026-12-16</current_date>\n','').replace('<current_date>2026-12-16</current_date>',''));
 assert.deepEqual(body,saved);
});
test('Messages string and text-block content; assistant, tools, metadata, signed and binary intact',()=>{
 const body={model:zone,metadata:{user_id:zone},tools:[{description:env,input_schema:{description:env}}],messages:[
  {role:'system',content:env},{role:'developer',content:[{type:'text',text:env}]},
  {role:'user',content:[{type:'text',text:`普通正文 ${zone}`},{type:'text',text:env},
   {type:'tool_result',content:env},{type:'tool_use',input:{prompt:env}},
   {type:'thinking',thinking:env,signature:'s'},{type:'text',text:env,signature:'s'},
   {type:'text',text:env,thoughtSignature:'s'},{type:'text',text:env,encrypted_content:'sealed'},
   {type:'image',source:{data:env}}]},
  {role:'assistant',content:env,tool_calls:[{function:{arguments:env}}]},
  {role:'tool',content:env},
 ]};
 const out=apply(body).out;
 assert.equal(out.messages[0].content,cleaned);assert.equal(out.messages[1].content[0].text,cleaned);
 assert.equal(out.messages[2].content[0].text,`普通正文 ${zone}`);assert.equal(out.messages[2].content[1].text,cleaned);
 assert.deepEqual(out.messages[2].content.slice(2),body.messages[2].content.slice(2));
 assert.deepEqual(out.messages.slice(3),body.messages.slice(3));
 for(const key of ['model','metadata','tools'])assert.deepEqual(out[key],body[key]);
});
test('Chat content and Responses instructions/input text; tool and reasoning items protected',()=>{
 assert.equal(apply({messages:[{role:'user',content:env}]}).out.messages[0].content,cleaned);
 assert.equal(apply({input:env}).out.input,cleaned);
 const body={instructions:env,input:[
  {type:'message',role:'user',content:[{type:'input_text',text:env}]},
  {role:'developer',content:env},
  {type:'message',role:'assistant',content:[{type:'output_text',text:env}]},
  {type:'function_call',arguments:env},{type:'function_call_output',output:env},
  {type:'custom_tool_call',input:env},{type:'custom_tool_call_output',output:env},
  {type:'reasoning',encrypted_content:env},
  {type:'message',role:'user',content:env,encrypted_content:'sealed'},
 ]};
 const out=apply(body).out;
 assert.equal(out.instructions,cleaned);assert.equal(out.input[0].content[0].text,cleaned);assert.equal(out.input[1].content,cleaned);
 assert.deepEqual(out.input.slice(2),body.input.slice(2));
});
test('whitespace, CRLF, repeated/nested blocks and inline tags; no global deletions',()=>{
 const input='<ENV >\r\n\tTimezone : Europe/London \r\n<environment_context>\r\n\t<timezone > UTC </timezone > \r\n</environment_context>\r\n</ENV >';
 assert.equal(apply({system:input}).out.system,'<ENV >\r\n<environment_context>\r\n</environment_context>\r\n</ENV >');
 assert.equal(apply({system:`${env}${env}`}).out.system,cleaned+cleaned);
 const outside=`Timezone: ${zone}\n<timezone>${zone}</timezone>\n<current_time>Friday at 17:26:11 GMT+8</current_time>\n${zone} +08:00`;
 assert.equal(apply({system:outside}).out.system,outside);
 const prose=`<env>\n说明：Timezone: ${zone}\nToday GMT+8 +08:00\n</env>`;
 assert.equal(apply({system:prose}).out.system,prose);
});
test('unclosed, mismatched, unknown tags and split text blocks are preserved',()=>{
 for(const system of [`<env>\nTimezone: ${zone}`,`<env><environment_context><timezone>${zone}</timezone></env>`,`<other><timezone>${zone}</timezone></other>`])assert.equal(apply({system}).out.system,system);
 const system=[{type:'text',text:'<env>\n'},{type:'text',text:`Timezone: ${zone}\n</env>`}];
 assert.deepEqual(apply({system}).out.system,system);
});
test('composes with directory rewrite and admission; response text is untouched',()=>{
 const body={system:`CWD: /client/root\n${env}`,messages:[]};
 const {out,ctx}=apply(body,{enabled:true,normalizeClientPaths:true,dailyNewSessions:1});
 assert.equal(out.system,`CWD: /__client_workspace__\n${cleaned}`);
 const reply={content:[{type:'text',text:env}]};assert.deepEqual(onResponse(reply,ctx),reply);
 const event={type:'content_block_delta',index:0,delta:{type:'text_delta',text:env}};assert.deepEqual(onEvent(event,ctx),event);
});

const clock='<current_time>\nFriday, December 11, 2026 at 17:26:11 GMT+8\n</current_time>';
const reminder=`<system-reminder data-role="additional-data">\n${clock}\nOther context stays.\n</system-reminder>`;
const noClock=reminder.replace(clock,'');
test('current_time is removed whole inside a reminder, independently of offset or timezone',()=>{
 for(const value of ['Friday at 17:26:11 GMT+8','2026-12-16T10:00:00Z','10:00 UTC-5','10:00 Asia/Shanghai','10:00','']) {
  const hint=`<current_time>${value}</current_time>`,text=`before <system-reminder>${hint}other</system-reminder> after`;
  assert.equal(apply({system:text}).out.system,'before <system-reminder>other</system-reminder> after');
 }
 assert.equal(apply({system:reminder}).out.system,noClock);
 assert.equal(apply({system:reminder},{stripClientTimezone:false}).out.system,reminder);
});
test('current_time works in all three protocols and preserves surrounding text and input',()=>{
 const body={system:[{type:'text',text:reminder}],instructions:reminder,
  messages:[{role:'system',content:reminder},{role:'developer',content:reminder},{role:'user',content:[{type:'text',text:reminder}]}],
  input:[{role:'user',type:'message',content:[{type:'input_text',text:reminder}]}]};
 const saved=structuredClone(body),out=stripClientTimezone(body);
 assert.equal(out.system[0].text,noClock);assert.equal(out.instructions,noClock);
 assert.equal(out.messages[0].content,noClock);assert.equal(out.messages[1].content,noClock);
 assert.equal(out.messages[2].content[0].text,noClock);assert.equal(out.input[0].content[0].text,noClock);
 assert.equal(stripClientTimezone({input:reminder}).input,noClock);assert.deepEqual(body,saved);
});
test('current_time repeats, whitespace, CRLF, nested reminders and existing env cleanup compose',()=>{
 const text=`<SYSTEM-REMINDER data-role='additional-data'>\r\n<CURRENT_TIME >GMT+8</CURRENT_TIME >\r\n${env}${reminder}${clock}\r\n</SYSTEM-REMINDER>`;
 assert.equal(apply({system:text}).out.system,`<SYSTEM-REMINDER data-role='additional-data'>\r\n\r\n${cleaned}${noClock}\r\n</SYSTEM-REMINDER>`);
});
test('current_time outside reminders and incomplete or cross-block hints are unchanged',()=>{
 for(const text of [clock,`<env>${clock}</env>`,`<system-reminder>${clock}`,`<system-reminder><current_time>GMT+8</system-reminder>`]) {
  assert.equal(apply({system:text}).out.system,text);
 }
 const parts=[{type:'text',text:'<system-reminder>'},{type:'text',text:clock+'</system-reminder>'}];
 assert.deepEqual(apply({system:parts}).out.system,parts);
});
test('current_time in assistant history, tools, results and opaque blocks is protected',()=>{
 const body={tools:[{description:reminder}],metadata:{text:reminder},messages:[
  {role:'assistant',content:reminder},{role:'tool',content:reminder},
  {role:'user',content:[{type:'tool_result',content:reminder},{type:'tool_use',input:{prompt:reminder}},
   {type:'text',text:reminder,signature:'sig'},{type:'thinking',thinking:reminder,signature:'sig'}]}]};
 assert.deepEqual(apply(body).out,body);
 const response={content:[{type:'text',text:reminder}]};assert.deepEqual(onResponse(response,{state:{}}),response);
});

test('Chinese Shanghai timezone declarations cover online prose and backtick variants',()=>{
 for(const line of ['时区：Asia/Shanghai','时区：`Asia/Shanghai`','- 时区：Asia/Shanghai','  * 时区 : `Asia/Shanghai`  ','+ 时区: Asia/Shanghai。']) {
  assert.equal(apply({system:`before\n${line}\nafter`}).out.system,'before\nafter',line);
  assert.equal(apply({system:line}).out.system,'[timezone omitted]');
 }
 const input='时区：Asia/Shanghai。已读取 `METRIC-DICTIONARY.md` 的 PM 一节，并按要求执行。';
 assert.equal(apply({messages:[{role:'user',content:input}]}).out.messages[0].content,'已读取 `METRIC-DICTIONARY.md` 的 PM 一节，并按要求执行。');
 assert.equal(apply({system:'时区：`Asia/Shanghai`，后续正文。'}).out.system,'后续正文。');
 assert.equal(apply({system:'时区：Asia/Shanghai\r\n其他信息'}).out.system,'其他信息');
});
test('Chinese declaration removal applies in three protocols but preserves nondeclarations and tools',()=>{
 const line='- 时区：`Asia/Shanghai`';
 const body={instructions:line,system:[{type:'text',text:line}],input:[{role:'user',content:[{type:'input_text',text:line}]}],messages:[{role:'user',content:[{type:'text',text:line},{type:'tool_use',input:{prompt:line}},{type:'tool_result',content:line},{type:'text',text:line,signature:'sig'}]},{role:'assistant',content:line}],tools:[{description:line}],metadata:{timezone:zone}};
 const out=apply(body).out;
 assert.equal(out.instructions,'[timezone omitted]');assert.equal(out.system[0].text,'[timezone omitted]');assert.equal(out.input[0].content[0].text,'[timezone omitted]');assert.equal(out.messages[0].content[0].text,'[timezone omitted]');
 assert.deepEqual(out.messages[0].content.slice(1),body.messages[0].content.slice(1));assert.deepEqual(out.messages[1],body.messages[1]);assert.deepEqual(out.tools,body.tools);assert.deepEqual(out.metadata,body.metadata);
 for(const text of ['按时区：Asia/Shanghai 统计','时区：Asia/Shanghai_other','时区：Asia/Shanghai/extra','时区：`Asia/Shanghai','时区：America/New_York','Asia/Shanghai','-\n时区：Asia/Tokyo'])assert.equal(apply({system:text}).out.system,text);
 assert.deepEqual(apply(body,{stripClientTimezone:false}).out,body);
});

test('complete current_date tags are removed from all three environment blocks',()=>{
 for(const tag of ['env','environment_context','codex_apps_client_time_context']) {
  const input=`<${tag}>\r\n  <current_date>2026-12-10</current_date>\r\n<cwd>/project</cwd><current_date>2026-12-16</current_date>\r\n</${tag}>`;
  const expected=`<${tag}>\r\n<cwd>/project</cwd>\r\n</${tag}>`;
  assert.equal(apply({system:input}).out.system,expected);
  assert.equal(apply({messages:[{role:'user',content:[{type:'text',text:input}]}]}).out.messages[0].content[0].text,expected);
  assert.equal(apply({instructions:input,input:[{role:'user',content:[{type:'input_text',text:input}]}]}).out.input[0].content[0].text,expected);
  assert.equal(apply({input}).out.input,expected);
  assert.equal(apply({system:input},{stripClientTimezone:false}).out.system,input);
 }
 assert.equal(apply({system:'<ENV><CURRENT_DATE >\n2026-12-10\n</CURRENT_DATE ></ENV>'}).out.system,'<ENV></ENV>');
});
test('date removal preserves ordinary dates, unrelated tags, tools, assistant and sealed text',()=>{
 const hint='<current_date>2026-12-10</current_date>',environment=`<environment_context>${hint}</environment_context>`;
 for(const text of [hint,'日期：2026-12-10',`<system-reminder>${hint}</system-reminder>`,`<environment_context>${hint}`,`<env><current_date>2026-12-10</env>`])assert.equal(apply({system:text}).out.system,text);
 const body={messages:[{role:'assistant',content:environment},{role:'tool',content:environment},{role:'user',content:[{type:'tool_result',content:environment},{type:'tool_use',input:{text:environment}},{type:'text',text:environment,signature:'sig'}]}],tools:[{description:environment}]};
 assert.deepEqual(apply(body).out,body);
 const split=[{type:'text',text:'<env><current_date>'},{type:'text',text:'2026-12-10</current_date></env>'}];
 assert.deepEqual(apply({system:split}).out.system,split);
 const reply={content:[{type:'text',text:environment}]};assert.deepEqual(onResponse(reply,{state:{}}),reply);
});

test('standalone English dates removed from system instructions and system/developer roles only',()=>{
 const date="Today's date is 2026-12-08.",text=`before\n${date}\nafter`,want='before\nafter';
 const body={system:[{type:'text',text}],instructions:text,messages:[
  {role:'system',content:text},{role:'developer',content:[{type:'text',text}]},
  {role:'user',content:text},{role:'assistant',content:text},{role:'tool',content:text}],
  input:[{role:'developer',content:[{type:'input_text',text}]},{role:'user',content:text}]};
 const saved=structuredClone(body),out=apply(body).out;
 assert.equal(out.system[0].text,want);assert.equal(out.instructions,want);assert.equal(out.messages[0].content,want);assert.equal(out.messages[1].content[0].text,want);
 assert.equal(out.input[0].content[0].text,want);assert.equal(out.input[1].content,text);
 assert.deepEqual(out.messages.slice(2),body.messages.slice(2));assert.deepEqual(body,saved);
 assert.equal(apply({system:date}).out.system,'[timezone omitted]');
 assert.equal(apply({input:text}).out.input,text);
 assert.deepEqual(apply(body,{stripClientTimezone:false}).out,body);
});
test('currentDate heading plus immediate date removed inside user reminders with other rules preserved',()=>{
 const section="# currentDate\nToday's date is 2026-11-27.\n";
 const text=`before\n<system-reminder>\nOther instructions.\n${section}Keep this rule.\n</system-reminder>\nafter`;
 const wanted=text.replace(section,'');
 assert.equal(apply({messages:[{role:'user',content:[{type:'text',text}]}]}).out.messages[0].content[0].text,wanted);
 assert.equal(apply({system:text}).out.system,wanted);
 for(const prefix of ['# currentDate\r\n', '  # CURRENTDATE  \r\n\t\r\n']) {
  const body=`<system-reminder data-role="additional-data">\r\n${prefix}\ttoday's date is 2026-12-08. \r\nkeep\r\n</system-reminder>`;
  assert.equal(apply({messages:[{role:'user',content:body}]}).out.messages[0].content,'<system-reminder data-role="additional-data">\r\nkeep\r\n</system-reminder>');
 }
 const repeated=`<system-reminder>\n${section}${section}</system-reminder>`;
 assert.equal(apply({input:repeated}).out.input,'<system-reminder>\n</system-reminder>');
});
test('English date rules do not consume examples, generic date rules, unrelated headings or incomplete reminders',()=>{
 for(const text of ["Today's date: stated by the system in the conversation, not by files", "Example: Today's date is 2026-12-08.","Today's date is 2026-12-08. Continue working.","Today's date is YYYY-MM-DD.","File: 2026-12-08.md"])assert.equal(apply({system:text}).out.system,text);
 for(const text of ["# currentDate\nToday's date is 2026-12-08.","<system-reminder>\n# currentDate\nOther instructions.\nToday's date is 2026-12-08.\n</system-reminder>","<system-reminder>\nToday's date is 2026-12-08.\n</system-reminder>","<system-reminder>\n# currentDate\nToday's date is 2026-12-08."])assert.equal(apply({messages:[{role:'user',content:text}]}).out.messages[0].content,text);
 const text="# currentDate\nToday's date is 2026-12-08.\n",reminder=`<system-reminder>\n${text}</system-reminder>`;
 const body={system:[{type:'text',text,signature:'sig'}],messages:[{role:'assistant',content:reminder},{role:'user',content:[{type:'tool_result',content:reminder},{type:'tool_use',input:{prompt:reminder}},{type:'text',text:reminder,encrypted_content:'sealed'}]}],tools:[{description:text}],metadata:{text}};
 assert.deepEqual(apply(body).out,body);
 const split=[{type:'text',text:'<system-reminder>\n# currentDate\n'},{type:'text',text:"Today's date is 2026-12-08.\n</system-reminder>"}];
 assert.deepEqual(apply({messages:[{role:'user',content:split}]}).out.messages[0].content,split);
});

test('user Environment reminders strip standalone dates without currentDate and preserve merge markers',()=>{
 for(const heading of ['# Environment','# Environment update'])for(const closing of ['\n</system-reminder>','</system-reminder>']) {
  const date="Today's date is 2026-12-10.";
  const text=`<system-reminder>\n${heading}\nYou have been invoked in the following environment:\n - Platform: win32\n - Shell: PowerShell\n - Primary working directory: /project\n\n${date}${closing}`;
  const wanted=text.replace(date+(closing.startsWith('\n')?'\n':''),'');
  const body={messages:[{role:'user',content:[{type:'text',text}]}]};
  assert.equal(apply(body).out.messages[0].content[0].text,wanted);
  assert.deepEqual(apply(body,{stripClientTimezone:false}).out,body);
  assert.equal(apply({input:text}).out.input,wanted);
  assert.equal(apply({input:[{type:'message',role:'user',content:[{type:'input_text',text}]}]}).out.input[0].content[0].text,wanted);
 }
});
test('Environment date cleanup leaves generic reminders, prose, tools and signed blocks intact',()=>{
 const date="Today's date is 2026-12-10.",valid=`<system-reminder>\n# Environment\n${date}\nKeep other instructions.\n</system-reminder>`;
 for(const text of [date,`# Environment\n${date}`,`<system-reminder>\nOther context\n# Environment\n${date}\n</system-reminder>`,`<system-reminder>\n# Environment\n${date}`,`<system-reminder>\n# Environment\nExample: ${date}\nToday's date: read the system statement.\n</system-reminder>`])assert.equal(apply({messages:[{role:'user',content:text}]}).out.messages[0].content,text);
 const body={messages:[{role:'assistant',content:valid},{role:'user',content:[{type:'tool_result',content:valid},{type:'tool_use',input:{text:valid}},{type:'text',text:valid,signature:'sig'}]}]};
 assert.deepEqual(apply(body).out,body);
 const split=[{type:'text',text:'<system-reminder>\n# Environment\n'},{type:'text',text:date+'\n</system-reminder>'}];assert.deepEqual(apply({messages:[{role:'user',content:split}]}).out.messages[0].content,split);
});
test('Environment reminder date cleanup handles CRLF and repeated declarations',()=>{
 const text="<system-reminder data-role=\"additional-data\">\r\n# Environment\r\n  Today's date is 2026-12-10.\r\nKeep.\r\nToday's date is 2026-12-11.\r\n</system-reminder>";
 assert.equal(apply({messages:[{role:'user',content:text}]}).out.messages[0].content,'<system-reminder data-role="additional-data">\r\n# Environment\r\nKeep.\r\n</system-reminder>');
});
