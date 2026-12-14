import {test} from 'node:test';
import assert from 'node:assert/strict';
import {onResponse,onEvent} from '../limit.middleware.mjs';
import {pathMapping} from '../lib/paths.mjs';
const virtual='/Users/chen.lin/work/magpie',root='/Users/alice/project';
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
 test(`${protocol}: complete paths in a delta restore, uncertain chunk boundaries preserve every character`,()=>{
  const {send}=driver(protocol);assert.equal(send(`Read ${virtual}/src; `),`Read ${root}/src; `);
  assert.equal(send(virtual),virtual);assert.equal(send('-other '),'-other ');
  // Previous chunk ended inside a word: no false root match at next chunk start.
  assert.equal(send('prefix'),'prefix');assert.equal(send(`${virtual}/file `),`${virtual}/file `);
  const pieces=['read /work','space/client-project/a ', '/workspace/client-','project/b ', '/work'];
  assert.equal(pieces.map(send).join(''),pieces.join(''));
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
test('interleaved text blocks/choices/items do not share left context; lifecycle events remain intact',()=>{
 const ctx=context();
 const msg=(index,text)=>({type:'content_block_delta',index,delta:{type:'text_delta',text}});
 onEvent(msg(0,'word'),ctx);assert.equal(onEvent(msg(1,`${virtual}/x `),ctx).delta.text,`${root}/x `);
 const stop={type:'content_block_stop',index:0};assert.deepEqual(onEvent(stop,ctx),stop);
 onEvent({type:'content_block_start',index:0,content_block:{type:'text',text:''}},ctx);assert.equal(onEvent(msg(0,`${virtual}/x `),ctx).delta.text,`${root}/x `);
 const cc=context();onEvent({choices:[{index:0,delta:{content:'word'}}]},cc);assert.equal(onEvent({choices:[{index:1,delta:{content:`${virtual}/x `}}]},cc).choices[0].delta.content,`${root}/x `);
 const rc=context();onEvent({type:'response.output_item.added',output_index:0,item:{id:'a',type:'message',content:[]}},rc);
 onEvent({type:'response.output_text.delta',output_index:0,content_index:0,delta:'word'},rc);
 assert.equal(onEvent({type:'response.output_text.delta',item_id:'a',content_index:0,delta:`${virtual}/x `},rc).delta,`${virtual}/x `);
 assert.equal(onEvent({type:'response.output_text.delta',item_id:'b',content_index:0,delta:`${virtual}/x `},rc).delta,`${root}/x `);
 const end={choices:[{index:1,delta:{},finish_reason:'stop'}],usage:{total_tokens:4}};assert.deepEqual(onEvent(end,cc),end);
});
