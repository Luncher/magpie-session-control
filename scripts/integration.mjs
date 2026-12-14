import {mkdtemp, readFile, writeFile, rm, realpath} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const magpieArg=process.argv[2] ?? process.env.MAGPIE_SOURCE;
if(!magpieArg) throw new Error("Usage: npm run test:integration -- /path/to/magpie (Go and Bun required)");
const source=await realpath(resolve(magpieArg));
const root=fileURLToPath(new URL("../",import.meta.url));
const mod=await readFile(join(source,"go.mod"),"utf8");
if(!mod.includes("module github.com/yetone/magpie")) throw new Error("Not a Magpie checkout");
function command(cmd,args,opts={}) {
  const result=spawnSync(cmd,args,{encoding:"utf8",...opts});
  if(result.error) throw result.error;
  if(result.status!==0) throw new Error(`${cmd} failed (${result.status})\n${result.stdout??""}\n${result.stderr??""}`);
  return result.stdout?.trim();
}
// Resolve runtimes/caches before TestMain isolates HOME and PATH.
const caches=JSON.parse(command("go",["env","-json","GOPATH","GOMODCACHE","GOCACHE"]));
const bun=process.env.MAGPIE_BUN ?? command("bun",["-e","console.log(process.execPath)"]);
const work=await mkdtemp(join(tmpdir(),"magpie-session-control-integration-"));
try {
  const goVersion=mod.match(/^go (\S+)/m)[1];
  await writeFile(join(work,"go.mod"),`module github.com/yetone/magpie/session-control-integration\n\ngo ${goVersion}\n\nrequire github.com/yetone/magpie v0.0.0\nreplace github.com/yetone/magpie => ${JSON.stringify(source)}\n`);
  await writeFile(join(work,"integration_test.go"),await readFile(join(root,"test/integration/integration_test.go")));
  const result=spawnSync("go",["test","-mod=mod","-count=1","-v","-timeout=120s","."],{
    cwd:work,stdio:"inherit",env:{...process.env,...caches,MAGPIE_BUN:bun,SESSION_CONTROL_SOURCE:root},
  });
  if(result.error) throw result.error;
  process.exitCode=result.status ?? 1;
} finally { await rm(work,{recursive:true,force:true}); }
