import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {configuration} from '../lib/config.mjs';
import {createHook} from '../hooks.mjs';
import {onRequest} from '../limit.middleware.mjs';
const body=()=>({system:"CWD: /client/project\n<env>\nTimezone: Asia/Shanghai\n<current_date>2026-12-16</current_date>\n</env>",messages:[]});
function apply(options){
 const ctx={state:{},options,reject:(s,m)=>assert.fail(`${s} ${m}`)};
 const marked=createHook()(body(),{cwd:'/client/project',session:'s',protocol:'anthropic',options});
 return onRequest(marked,ctx);
}
test('omitted options enable both features and explicit false remains respected independently',()=>{
 assert.equal(configuration().normalizeClientPaths,true);assert.equal(configuration().stripClientTimezone,true);
 assert.equal(apply({}).system,'CWD: /__client_workspace__\n<env>\n</env>');
 assert.equal(apply({normalizeClientPaths:false,stripClientTimezone:false}).system,body().system);
 assert.equal(apply({normalizeClientPaths:false}).system,'CWD: /client/project\n<env>\n</env>');
 assert.equal(apply({stripClientTimezone:false}).system,body().system.replace('/client/project','/__client_workspace__'));
});
test('runtime defaults, package editor example and options script agree',()=>{
 const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 const example=JSON.parse(execFileSync(process.execPath,[new URL('../scripts/options.mjs',import.meta.url).pathname],{encoding:'utf8'}));
 for(const options of [pkg.magpie.options,example]) {
  assert.equal(options.normalizeClientPaths,true);assert.equal(options.stripClientTimezone,true);
  assert.equal(apply(options).system,'CWD: /__client_workspace__\n<env>\n</env>');
 }
});
