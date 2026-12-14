import {test} from 'node:test';
import assert from 'node:assert/strict';
import {translateText,translateValue,pathMapping} from '../lib/paths.mjs';
import {onResponse,onEvent} from '../limit.middleware.mjs';
const virtual='/workspace/client-project',source='/Users/alice/project';
const ctx=()=>({state:{pathMapping:pathMapping(source,virtual)}});
const punctuation=['。','，','；','：','！','？','、','）','】','》','〉','」','』','”','’'];
test('Chinese sentence punctuation and paired delimiters normalize and restore without losing punctuation',()=>{
 for(const [left,right] of [['','。'],['“','”'],['‘','’'],['（','）'],['【','】'],['《','》'],['「','」'],['『','』'],...punctuation.map(p=>['',p])]) {
  const map=pathMapping(source,virtual),original=left+source+right,normalized=left+virtual+right;
  assert.equal(translateText(original,map),normalized);
  assert.equal(translateText(normalized,map,true),original);
  const windows=pathMapping('D:\\My Work\\项目',virtual);
  assert.equal(translateText(left+'D:\\My Work\\项目'+right,windows),normalized);
 }
});
test('English sentence periods match at end or before delimiters, never filename suffixes',()=>{
 const map=pathMapping(source,virtual);
 for(const suffix of ['.','. Next sentence','.\n','.”','.)','.。']) {
  assert.equal(translateText(source+suffix,map,false,true),virtual+suffix);
  assert.equal(translateText(virtual+suffix,map,true,true),source+suffix);
 }
 for(const suffix of ['.git','.backup','..','./child','.中文','._cache','.-other']) {
  assert.equal(translateText(source+suffix,map,false,true),source+suffix);
  assert.equal(translateText(virtual+suffix,map,true,true),virtual+suffix);
 }
 assert.equal(translateText('.'+source,map),'.'+source);
 assert.equal(translateText(virtual+'/file.md',map,true),source+'/file.md');
});
test('tool argument values keep trailing dots and filename extensions unchanged',()=>{
 const c=ctx();
 for(const suffix of ['.','.git','.backup']) {
  const body={content:[{type:'tool_use',input:{path:virtual+suffix}}]};
  assert.equal(onResponse(body,c).content[0].input.path,virtual+suffix);
 }
});

test('request prose uses sentence periods while structured tool paths keep their literal suffix',()=>{
 const map=pathMapping(source,virtual);
 const original={system:`目录：${source}。 Directory: ${source}.`,messages:[{role:'user',content:`“${source}”`},{role:'assistant',content:[{type:'tool_use',input:{path:source+'.',other:source+'.git'}}]}],tools:[{description:`Root: ${source}.`,input_schema:{type:'object',description:`Root: ${source}.`,enum:[source+'.']}}]};
 const out=translateValue(original,map);
 assert.equal(out.system,`目录：${virtual}。 Directory: ${virtual}.`);
 assert.equal(out.messages[0].content,`“${virtual}”`);
 assert.equal(out.messages[1].content[0].input.path,source+'.');
 assert.equal(out.messages[1].content[0].input.other,source+'.git');
 assert.equal(out.tools[0].description,`Root: ${virtual}.`);
 assert.equal(out.tools[0].input_schema.description,`Root: ${virtual}.`);
 assert.deepEqual(out.tools[0].input_schema.enum,[source+'.']);
});
