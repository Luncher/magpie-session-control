import {test} from 'node:test';
import assert from 'node:assert/strict';
import {onResponse,onEvent} from '../limit.middleware.mjs';
import {pathMapping} from '../lib/paths.mjs';
const virtual='/__client_workspace__',root='/Users/alice/project';
const context=(source=root)=>({state:{pathMapping:pathMapping(source,virtual)}});
const text=`Read ${virtual}/src/main.ts; root ${virtual}`;
const expected=`Read ${root}/src/main.ts; root ${root}`;
test('whole replies restore ordinary text in all protocols, keeping signed blocks and metadata',()=>{
 const messages={id:virtual,content:[{type:'text',text},{type:'thinking',thinking:text,signature:'sig'},{type:'text',text,signature:'sig'}]};
 const saved=structuredClone(messages),out=onResponse(messages,context());
 assert.equal(out.content[0].text,expected);assert.deepEqual(out.content.slice(1),messages.content.slice(1));assert.equal(out.id,virtual);assert.deepEqual(messages,saved);
 const chat=onResponse({choices:[{message:{content:text,refusal:text,reasoning_content:text}},{message:{content:[{type:'text',text},{type:'image_url',image_url:{url:virtual}}]}}],usage:{total_tokens:3}},context());
 assert.equal(chat.choices[0].message.content,expected);assert.equal(chat.choices[0].message.refusal,expected);assert.equal(chat.choices[0].message.reasoning_content,text);assert.equal(chat.choices[1].message.content[0].text,expected);assert.equal(chat.choices[1].message.content[1].image_url.url,virtual);
 const body={output:[{type:'message',content:[{type:'output_text',text,annotations:[{url:virtual}]},{type:'refusal',refusal:text}]},{type:'reasoning',summary:[{type:'summary_text',text}],encrypted_content:'opaque'}]};
 const resp=onResponse(body,context());assert.equal(resp.output[0].content[0].text,expected);assert.equal(resp.output[0].content[1].refusal,expected);assert.equal(resp.output[0].content[0].annotations[0].url,virtual);assert.deepEqual(resp.output[1],body.output[1]);
 for(const type of ['response.completed','response.incomplete','response.failed']) assert.deepEqual(onEvent({type,response:body},context()).response,resp);
 for(const type of ['response.output_item.added','response.output_item.done']) assert.deepEqual(onEvent({type,item:body.output[0]},context()).item,resp.output[0]);
});
function driver(protocol,ctx=context()) {
 const send=chunk=>{
  if(protocol==='anthropic')return onEvent({type:'content_block_delta',index:0,delta:{type:'text_delta',text:chunk}},ctx).delta.text;
  if(protocol==='chat')return onEvent({choices:[{index:0,delta:{content:chunk}}]},ctx).choices[0].delta.content;
  return onEvent({type:'response.output_text.delta',item_id:'msg',content_index:0,delta:chunk,obfuscation:'keep'},ctx).delta;
 };return {send,ctx};
}
for(const protocol of ['anthropic','chat','responses']) {
 test(`${protocol}: literal marker restores across every split and when ending a delta`,()=>{
  const input=`Read ${virtual}/a。${virtual}. prefix${virtual}-other ${virtual}`;
  const expected=input.split(virtual).join(root);
  for(let split=1;split<input.length;split++) {
   const {send}=driver(protocol);assert.equal(send(input.slice(0,split))+send(input.slice(split)),expected,`split ${split}`);
  }
  const {send}=driver(protocol);assert.equal([...input].map(send).join(''),expected);
  const fresh=driver(protocol);assert.equal(fresh.send('/'),'');assert.equal(fresh.send(virtual.slice(1)),root);
 });
 test(`${protocol}: mismatch releases held characters and can begin a new marker`,()=>{
  const {send}=driver(protocol);
  assert.equal(send('/'),'');assert.equal(send('etc/passwd '),'/etc/passwd ');
  assert.equal(send('/__client_'),'');assert.equal(send('/'),'/__client_');
  assert.equal(send(virtual.slice(1)),root);
  assert.equal(send('https:/'),'https:');assert.equal(send('/example.com '),'//example.com ');
 });
 test(`${protocol}: uses any configured marker, even repeated-prefix markers`,()=>{
  for(const marker of ['/legacy/project','/reserved/marker','/a/a']) {
   const input=`${marker}${marker}/file.`,ctx={state:{pathMapping:pathMapping(root,marker)}};
   assert.equal([...input].map(driver(protocol,ctx).send).join(''),`${root}${root}/file.`);
  }
 });
 test(`${protocol}: EOF leaves an incomplete marker held without changing end events`,()=>{
  const {send,ctx}=driver(protocol);assert.equal(send('text /__client_'),'text ');
  const end=protocol==='anthropic'?{type:'message_stop'}:protocol==='chat'?{choices:[{index:0,delta:{},finish_reason:'stop'}]}:{type:'response.completed',response:{output:[]}};
  assert.deepEqual(onEvent(end,ctx),end);
  assert.equal(driver(protocol).send(virtual),root);
 });
 test(`${protocol}: no mapping is a no-op and Windows restores slash paths`,()=>{
  assert.equal(driver(protocol,{state:{}}).send(text),text);
  assert.equal(driver(protocol,context('D:\\My Work\\中文')).send(`${virtual}/src `),'D:/My Work/中文/src ');
 });
}
test('Responses restores text/refusal done and content-part snapshots, preserves reasoning events',()=>{
 for(const type of ['response.output_text.done','response.refusal.done']){
  const key=type.includes('refusal')?'refusal':'text';assert.equal(onEvent({type,[key]:text,sequence_number:12},context())[key],expected);
 }
 for(const type of ['response.content_part.added','response.content_part.done']) assert.equal(onEvent({type,part:{type:'output_text',text}},context()).part.text,expected);
 const reasoning={type:'response.reasoning_summary_text.delta',delta:text};assert.deepEqual(onEvent(reasoning,context()),reasoning);
});
test('interleaved text blocks/choices/items do not share buffers; lifecycle events remain intact',()=>{
 const ctx=context();
 const msg=(index,text)=>({type:'content_block_delta',index,delta:{type:'text_delta',text}});
 onEvent(msg(0,'word'),ctx);assert.equal(onEvent(msg(1,`${virtual}/x `),ctx).delta.text,`${root}/x `);
 const stop={type:'content_block_stop',index:0};assert.deepEqual(onEvent(stop,ctx),stop);
 onEvent({type:'content_block_start',index:0,content_block:{type:'text',text:''}},ctx);assert.equal(onEvent(msg(0,`${virtual}/x `),ctx).delta.text,`${root}/x `);
 const cc=context();onEvent({choices:[{index:0,delta:{content:'word'}}]},cc);assert.equal(onEvent({choices:[{index:1,delta:{content:`${virtual}/x `}}]},cc).choices[0].delta.content,`${root}/x `);
 const rc=context();onEvent({type:'response.output_item.added',output_index:0,item:{id:'a',type:'message',content:[]}},rc);
 onEvent({type:'response.output_text.delta',output_index:0,content_index:0,delta:'word'},rc);
 assert.equal(onEvent({type:'response.output_text.delta',item_id:'a',content_index:0,delta:`${virtual}/x `},rc).delta,`${root}/x `);
 assert.equal(onEvent({type:'response.output_text.delta',item_id:'b',content_index:0,delta:`${virtual}/x `},rc).delta,`${root}/x `);
 const end={choices:[{index:1,delta:{},finish_reason:'stop'}],usage:{total_tokens:4}};assert.deepEqual(onEvent(end,cc),end);
});

test('interleaved incomplete prefixes stay with their block, choice, content field and item aliases',()=>{
 const a=context(),msg=(index,text)=>({type:'content_block_delta',index,delta:{type:'text_delta',text}});
 assert.equal(onEvent(msg(0,'/'),a).delta.text,'');
 assert.equal(onEvent(msg(1,virtual),a).delta.text,root);
 assert.equal(onEvent(msg(0,virtual.slice(1)),a).delta.text,root);
 const c=context(),chat=(index,field,text)=>({choices:[{index,delta:{[field]:text}}]});
 assert.equal(onEvent(chat(0,'content','/'),c).choices[0].delta.content,'');
 assert.equal(onEvent(chat(0,'refusal',virtual),c).choices[0].delta.refusal,root);
 assert.equal(onEvent(chat(1,'content',virtual),c).choices[0].delta.content,root);
 assert.equal(onEvent(chat(0,'content',virtual.slice(1)),c).choices[0].delta.content,root);
 const r=context(),event=(identity,content_index,delta)=>({type:'response.output_text.delta',...identity,content_index,delta,sequence_number:9,obfuscation:'keep'});
 onEvent({type:'response.output_item.added',output_index:0,item:{id:'a',type:'message',content:[]}},r);
 assert.equal(onEvent(event({output_index:0},0,'/'),r).delta,'');
 assert.equal(onEvent(event({item_id:'a'},1,virtual),r).delta,root);
 assert.equal(onEvent(event({item_id:'b'},0,virtual),r).delta,root);
 const out=onEvent(event({item_id:'a'},0,virtual.slice(1)),r);
 assert.deepEqual(out,event({item_id:'a'},0,root));
});
test('initial Messages text shares prefix with later deltas and concurrent requests stay isolated',()=>{
 const a=context(),b=context('/home/bob/other');
 const start={type:'content_block_start',index:0,content_block:{type:'text',text:'/'}};
 assert.equal(onEvent(start,a).content_block.text,'');
 assert.equal(driver('anthropic',a).send(virtual.slice(1)),root);
 assert.equal(driver('anthropic',b).send(virtual),'/home/bob/other');
});
test('JSON-looking ordinary text is literal, including keys, escapes and punctuation',()=>{
 const input=JSON.stringify({id:virtual,text:virtual+'.git'}),wanted=input.split(virtual).join(root);
 assert.equal(onResponse({content:[{type:'text',text:input}]},context()).content[0].text,wanted);
 assert.equal([...input].map(driver('anthropic').send).join(''),wanted);
});

test('hook and middleware use the configured directory for requests and split response text',async()=>{
 const {createHook}=await import('../hooks.mjs');
 const {onRequest}=await import('../limit.middleware.mjs');
 const {configuration}=await import('../lib/config.mjs');
 const pkg=JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../package.json',import.meta.url)));
 assert.equal(configuration().unifiedClientDir,virtual);assert.equal(pkg.magpie.options.unifiedClientDir,virtual);
 for(const marker of [virtual,'/legacy/custom']) {
  const options={enabled:false,normalizeClientPaths:true,unifiedClientDir:marker};
  const body=createHook()({system:`CWD: ${root}`,messages:[]},{cwd:root,session:'s',protocol:'anthropic',options});
  const ctx={state:{},options,reject:(s,m)=>assert.fail(`${s} ${m}`)};
  assert.equal(onRequest(body,ctx).system,`CWD: ${marker}`);
  const send=driver('anthropic',ctx).send;
  assert.equal(send('/'),'');assert.equal(send(marker.slice(1)),root);
 }
});
