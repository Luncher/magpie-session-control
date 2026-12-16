import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {createHook} from "../hooks.mjs";
import {onRequest as enforce} from "../limit.middleware.mjs";
import {MARKER, MAX_AGE_MS} from "../lib/config.mjs";
import {hmacHex} from "../lib/signature.mjs";

const options = {signingKey:"5b".repeat(32), dailyNewSessions:2, normalizeClientPaths:false, stripClientTimezone:false};
const request = () => ({model:"claude-test", stream:true, system:"环境信息", tools:[{name:"shell",input_schema:{type:"object"}}], messages:[{role:"user",content:"你好 👋"}]});
function run(hook, session, changes = {}, body = request(), context = {}) {
  const opts = {...options,...changes};
  const original = structuredClone(body);
  const marked = hook(body,{session,agent:"claude",key:{id:"key-a"},options:opts,...context});
  const proof = marked[MARKER] && JSON.parse(marked[MARKER].payload);
  let rejection;
  const cleaned = enforce(marked,{state:{},options:opts,reject:(status,message)=>{ rejection={status,message}; }});
  delete original[MARKER];
  assert.deepEqual(cleaned,original);
  assert.equal(MARKER in cleaned,false);
  return {status:rejection?.status ?? 200, rejection, proof};
}
test("a session spends one slot across messages, retries and tool results",()=>{
  const hook=createHook();
  assert.equal(run(hook,"a").proof.used,1);
  const toolBody=request();
  toolBody.messages.push({role:"user",content:[{type:"tool_result",tool_use_id:"call",content:"done"}]});
  assert.equal(run(hook,"a",{},toolBody).proof.used,1);
  assert.equal(run(hook,"b").status,200);
  const rejected=run(hook,"c");
  assert.equal(rejected.status,429);
  assert.match(rejected.rejection.message,/2\/2/);
  assert.equal(run(hook,"a").status,200);
  assert.equal(run(hook,"c").status,429);
});
test("missing session toggle: reject or allow without using quota, including when full",()=>{
  const hook=createHook();
  assert.equal(run(hook,"").status,400);
  assert.equal(run(hook,undefined).status,400);
  assert.equal(run(hook,"",{rejectMissingSession:false}).proof.used,0);
  run(hook,"a"); run(hook,"b");
  assert.equal(run(hook,"",{rejectMissingSession:false}).status,200);
  assert.equal(run(hook,"c").status,429);
});
test("zero quota refuses only new sessions",()=>{
  const hook=createHook();
  run(hook,"old");
  assert.equal(run(hook,"old",{dailyNewSessions:0}).status,200);
  assert.equal(run(hook,"new",{dailyNewSessions:0}).status,429);
  assert.equal(run(hook,"",{dailyNewSessions:0,rejectMissingSession:false}).status,200);
});
test("parallel requests cannot overspend quota or count one session twice",async()=>{
  const hook=createHook();
  const results=await Promise.all(Array.from({length:100},(_,i)=>Promise.resolve().then(()=>run(hook,`s-${i}`,{dailyNewSessions:7}))));
  assert.equal(results.filter(r=>r.status===200).length,7);
  assert.equal(results.filter(r=>r.status===429).length,93);
  const repeated=createHook();
  const same=await Promise.all(Array.from({length:50},()=>Promise.resolve().then(()=>run(repeated,"same"))));
  assert.ok(same.every(r=>r.status===200&&r.proof.used===1));
  assert.equal(run(repeated,"second").status,200);
  assert.equal(run(repeated,"third").status,429);
});
test("timezone midnight gives a fresh quota and yesterday's session remains free",()=>{
  let time=Date.parse("2026-12-14T15:59:59Z");
  const hook=createHook(()=>time);
  function marked(session) {
    const body=hook(request(),{session,agent:"claude",options:{...options,dailyNewSessions:1}});
    return JSON.parse(body[MARKER].payload);
  }
  assert.equal(marked("old").day,"2026-12-14");
  assert.equal(marked("tomorrow").code,"quota_exceeded");
  time+=1000;
  assert.equal(marked("old").code,"existing");
  assert.equal(marked("old").used,0);
  assert.equal(marked("tomorrow").code,"admitted");
  assert.equal(marked("tomorrow").day,"2026-12-15");
  assert.equal(marked("another").code,"quota_exceeded");
  time-=1000; // Returning to a previous day cannot reset that day's quota.
  assert.equal(marked("another").code,"quota_exceeded");
});
test("key and agent are namespaces, no inference from body or model",()=>{
  const hook=createHook();
  assert.equal(run(hook,"id").status,200);
  assert.equal(run(hook,"id",{},request(),{key:{id:"key-b"}}).status,200);
  assert.equal(run(hook,"id",{},request(),{agent:"codex"}).status,429);
  const body=request(); body.model="other";
  assert.equal(run(hook,"id",{},body).status,200);
  body.metadata={user_id:"body-session"};
  assert.equal(run(hook,"",{},body).status,400);
});
test("disabled mode strips private field and does not reserve a session",()=>{
  const hook=createHook();
  const body=request(); body[MARKER]={payload:"client forged"};
  assert.equal(run(hook,"a",{enabled:false,signingKey:""},body).status,200);
  assert.equal(run(hook,"a").proof.code,"admitted");
});
test("bad options fail closed and do not consume quota",()=>{
  const hook=createHook();
  for(const changes of [{signingKey:"invalid"},{enabled:"false"},{rejectMissingSession:1},{dailyNewSessions:-1},{dailyNewSessions:1.5},{timezone:"not/a/zone"}]) {
    assert.equal(run(hook,"a",changes).status,503);
  }
  assert.equal(run(hook,"a").proof.used,1);
});
test("omitted, empty and null signingKey use the built-in default",()=>{
  for (const signingKey of [undefined, "", null]) {
    const hook = createHook();
    assert.equal(run(hook,"a",{signingKey}).status,200);
    assert.equal(run(hook,"a",{signingKey}).proof.used,1);
    assert.equal(run(hook,"b",{signingKey}).status,200);
    assert.equal(run(hook,"c",{signingKey}).status,429);
  }
});
test("the exact package options example is usable without generating a key",async()=>{
  const {readFile} = await import("node:fs/promises");
  const pkg = JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"));
  const body = createHook()(request(),{session:"example",protocol:"anthropic",options:pkg.magpie.options});
  let rejected;
  const cleaned = enforce(body,{state:{},options:pkg.magpie.options,reject:s=>{rejected=s;}});
  assert.equal(rejected,undefined);
  assert.equal(MARKER in cleaned,false);
});
test("client marker is overwritten; missing, forged, tampered and stale proofs fail",()=>{
  const hook=createHook();
  const body=request(); body[MARKER]={payload:"forged",mac:"0".repeat(64)};
  assert.equal(run(hook,"a",{},body).status,200);
  function check(body) {
    let status=200;
    const out=enforce(body,{state:{},options,reject:s=>{status=s;}});
    assert.equal(MARKER in out,false);
    return status;
  }
  assert.equal(check(request()),503);
  const marked=hook(request(),{session:"a",options});
  marked[MARKER].payload=marked[MARKER].payload.replace("admitted","existing");
  assert.equal(check(marked),503);
  const stale=createHook(()=>Date.now()-MAX_AGE_MS-10000)(request(),{session:"a",options});
  assert.equal(check(stale),503);
  const future=createHook(()=>Date.now()+60000)(request(),{session:"a",options});
  assert.equal(check(future),503);
  const mismatch=hook(request(),{session:"a",options});
  let status;
  enforce(mismatch,{state:{},options:{...options,dailyNewSessions:99},reject:s=>{status=s;}});
  assert.equal(status,503);
});
test("host recreation starts a fresh in-memory ledger",()=>{
  const first=createHook();
  run(first,"a"); run(first,"b");
  assert.equal(run(first,"c").status,429);
  assert.equal(run(createHook(),"c").proof.used,1);
});
test("portable HMAC agrees with Node crypto including multi-block payloads",()=>{
  for(const key of ["00".repeat(32),"0b".repeat(32),"a5".repeat(32)]) {
    for(const text of ["", "Hi There", "a".repeat(55),"b".repeat(64),"c".repeat(127),"d".repeat(1024)]) {
      assert.equal(hmacHex(key,text),createHmac("sha256",Buffer.from(key,"hex")).update(text).digest("hex"));
    }
  }
});
