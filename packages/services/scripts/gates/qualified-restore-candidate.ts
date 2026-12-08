/** Private acceptance tooling only: the checks of a qualified restore. Its runner and fixture used the removed
 * native validation job and are gone until the gate gets a new subject. No deployment, migration, admission opening,
 * bucket inventory, provider call or native credential provisioning. */
import { isAbsolute } from "node:path";

const host="ep-wispy-field-b5wyn9o3.c-7.us-east-2.aws.neon.tech",databaseName="serverless_pipeline_gates";
const invocationEpoch=8,restoredEpoch=10;
const pgVersion="18.6",pgMajor=18;
const invalid=()=>Error("qualified_restore_gate_refused");
export function candidateRestoreUtilityTimeout(deadline:number,now:number){
 if(!Number.isFinite(deadline)||!Number.isFinite(now))throw invalid();
 const timeout=Math.min(180000,deadline-now-30000);if(!Number.isFinite(timeout)||timeout<1000)throw invalid();return timeout;
}
export function candidateRestorePostgresVersion(tool:"pg_dump"|"pg_restore",output:string,serverVersionNumber:number){
 const version=new RegExp(`^${tool} \\(PostgreSQL\\) 18\\.6(?: \\(Debian [A-Za-z0-9.+~:-]+\\))?$`);
 if(!Number.isInteger(serverVersionNumber)||Math.floor(serverVersionNumber/10000)!==pgMajor||!version.test(output.trim()))throw invalid();
 return {utilityVersion:pgVersion,serverMajor:pgMajor};
}
export function candidateRestoreOperatorSelection(sandboxId:string|undefined,journalPath:string|undefined){
 if(sandboxId===undefined&&journalPath===undefined)return null;
 if(!sandboxId||!/^sb-[A-Za-z0-9]{20,40}$/.test(sandboxId)||!journalPath||!isAbsolute(journalPath)||[...journalPath].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127))throw invalid();
 return{sandboxId,journalPath};
}
const uuid=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export function candidateRestoreTarget(raw:string){
 const target=new URL(raw);
 if(!["postgres:","postgresql:"].includes(target.protocol)||target.hostname!==host||target.pathname!==`/${databaseName}`||target.hash||!target.username||!target.password||target.port&&target.port!=="5432"||target.searchParams.get("sslmode")!=="verify-full"||[...target.searchParams.keys()].some(key=>!["sslmode","schema"].includes(key))||target.searchParams.has("schema")&&target.searchParams.get("schema")!=="public")throw invalid();
 target.searchParams.delete("schema");return target;
}
interface Journal{version:1;runId:string;jobId:string;dispatchId:string;attemptToken:string;artifactId:string;commandSha256:string;operationDeadlineAt:string;fencedVersion:string;snapshotPath:string;proofPath:string;refusalPath:string}
export function candidateRestoreJournal(raw:unknown):Journal{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw invalid();
 const j=raw as Journal;
 const keys=["version","runId","jobId","dispatchId","attemptToken","artifactId","commandSha256","operationDeadlineAt","fencedVersion","snapshotPath","proofPath","refusalPath"];
 const files=[j.snapshotPath,j.proofPath,j.refusalPath];
 if(Object.keys(j).sort().join(",")!==keys.sort().join(",")||j.version!==1||
  ![j.runId,j.jobId,j.dispatchId,j.attemptToken,j.artifactId].every(uuid)||typeof j.commandSha256!=="string"||!/^[a-f0-9]{64}$/.test(j.commandSha256)||
  typeof j.operationDeadlineAt!=="string"||!Number.isFinite(Date.parse(j.operationDeadlineAt))||new Date(j.operationDeadlineAt).toISOString()!==j.operationDeadlineAt||
  typeof j.fencedVersion!=="string"||!/^[A-Za-z0-9_-]{1,160}$/.test(j.fencedVersion)||
  !files.every(path=>typeof path==="string"&&isAbsolute(path)&&![...path].some(char=>char.charCodeAt(0)<32||char.charCodeAt(0)===127))||new Set(files).size!==3)throw invalid();
 return j;
}
export function candidateRestoreRefusal(raw:unknown,j:Journal){
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw invalid();
 const report=raw as Record<string,unknown>;
 if(report.event!=="restore_fault_refused"||report.runId!==j.runId||report.sourceEpoch!==invocationEpoch||report.targetEpoch!==restoredEpoch||report.attemptToken!==j.attemptToken||report.artifactId!==j.artifactId||report.dispatchId!==j.dispatchId||report.refusal!=="superseded"||report.commandSha256!==j.commandSha256)throw invalid();
 return report;
}
