import {
  BadRequestException, ConflictException, Inject, Injectable,
  NotFoundException, OnModuleDestroy, ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DeliveryService } from '../delivery/delivery.service';
import { type Profile, readProfiles, runIsolated, safeId, type SandboxResult } from './verification.runner';

type PlanStatus = 'awaiting-approval'|'running'|SandboxResult['status'];
type Plan = {
  id:string; runId:string; ticketId:string; revision:number; candidateCommit:string; profileId:string;
  executable:string; args:string[]; timeoutMs:number; status:PlanStatus; createdAt:string;
  approvedAt?:string; finishedAt?:string; exitCode?:number|null; output?:string; durationMs?:number;
};
type Row = {payload:string; binding:string};
const digest = (x: object) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hash = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const now=()=>new Date().toISOString();

function checkedId(value: unknown, message: string) {
  if(typeof value!=='string'||!safeId.test(value)) throw new BadRequestException(message);
  return value;
}
function checkedCommit(value: unknown) {
  if(typeof value!=='string'||!hash.test(value)) throw new BadRequestException('Choose the exact candidate commit.');
  return value;
}
function body(value: unknown): Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value)) throw new BadRequestException('Use a JSON object.');
  return value as Record<string,unknown>;
}
function rejectAdditional(value: Record<string,unknown>, allowed: string[]) {
  if(Object.keys(value).some(k=>!allowed.includes(k))) throw new BadRequestException('Verification accepts only the reviewed profile and candidate details.');
}

@Injectable()
export class VerificationService implements OnModuleDestroy {
  private readonly db:DatabaseSync;
  private active=false;
  constructor(@Inject(DeliveryService) private readonly delivery: DeliveryService) {
    const base=process.env.ASANA_DB_PATH??resolve(process.cwd(),'.data','tickets.sqlite');
    const file=base===':memory:'?base:resolve(base)+'.verification.sqlite';
    if(file!==':memory:') mkdirSync(dirname(file),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS verification_plans (
        id TEXT PRIMARY KEY, payload TEXT NOT NULL, binding TEXT NOT NULL, status TEXT NOT NULL
      );`);
    // A previous process may have stopped after consuming approval. Never replay it.
    const orphaned=this.db.prepare("SELECT id,payload FROM verification_plans WHERE status='running'").all() as {id:string,payload:string}[];
    for (const item of orphaned) {
      const plan:Plan={...JSON.parse(item.payload),status:'blocked',exitCode:null,finishedAt:now(),output:'Run was interrupted. Review and approve a new plan to retry.'};
      this.db.prepare("UPDATE verification_plans SET payload=?,status='blocked' WHERE id=? AND status='running'").run(JSON.stringify(plan),item.id);
    }
  }
  onModuleDestroy(){this.db.close();}
  private profiles(checkout:string){
    return readProfiles(process.env.ASANA_TEST_PROFILES_JSON).filter(p=>p.checkout===checkout);
  }
  available(runId:unknown, candidateCommit:unknown){
    const candidate=this.delivery.candidateForVerification(checkedId(runId,'Choose a delivery candidate.'),checkedCommit(candidateCommit));
    const profiles=this.profiles(candidate.sourceCheckout);
    return {available:profiles.length>0,profiles:profiles.map(({checkout:_checkout,...value})=>value),
      ...(profiles.length===0?{reason:'No approved local test profiles are configured for this repository.'}:{})};
  }
  plan(raw:unknown){
    const data=body(raw);rejectAdditional(data,['runId','candidateCommit','profileId']);
    const runId=checkedId(data.runId,'Choose a delivery candidate.');
    const commit=checkedCommit(data.candidateCommit);
    const profileId=checkedId(data.profileId,'Choose an allowed test profile.');
    const c=this.delivery.candidateForVerification(runId,commit);
    const profile=this.profiles(c.sourceCheckout).find(p=>p.id===profileId);
    if(!profile) throw new BadRequestException('This test profile is not allowed for the selected repository.');
    const plan:Plan={id:randomUUID(),runId,ticketId:c.ticketId,revision:c.revision,candidateCommit:commit,profileId,
      executable:profile.executable,args:profile.args,timeoutMs:profile.timeoutMs,status:'awaiting-approval',createdAt:now()};
    this.db.prepare('INSERT INTO verification_plans(id,payload,binding,status) VALUES(?,?,?,?)')
      .run(plan.id,JSON.stringify(plan),this.binding(plan,profile),'awaiting-approval');
    return plan;
  }
  private binding(plan:Plan,profile:Profile){
    return digest({id:plan.id,runId:plan.runId,ticketId:plan.ticketId,revision:plan.revision,commit:plan.candidateCommit,profile});
  }
  private read(id:unknown){
    const parsed=checkedId(id,'Invalid verification plan ID.');
    const row=this.db.prepare('SELECT payload,binding FROM verification_plans WHERE id=?').get(parsed) as Row|undefined;
    if(!row)throw new NotFoundException('Verification plan was not found.');
    return {plan:JSON.parse(row.payload) as Plan,binding:row.binding};
  }
  get(id:unknown){return this.read(id).plan;}
  history(runId:unknown, candidateCommit:unknown){
    const id=checkedId(runId,'Choose a delivery candidate.');
    const commit=checkedCommit(candidateCommit);
    const found=this.db.prepare(`SELECT payload FROM verification_plans
      WHERE json_extract(payload,'$.runId')=? AND json_extract(payload,'$.candidateCommit')=?
      ORDER BY rowid DESC LIMIT 20`).all(id,commit) as {payload:string}[];
    return {items:found.map(item=>JSON.parse(item.payload) as Plan)};
  }
  async start(id:unknown,raw:unknown):Promise<Plan>{
    const data=body(raw);rejectAdditional(data,['confirm']);
    if(data.confirm!==true) throw new BadRequestException('Confirm the exact approved test plan before running it.');
    const {plan,binding}=this.read(id);
    if(plan.status!=='awaiting-approval') throw new ConflictException('Create and approve a new test plan to retry.');
    if(this.active) throw new ServiceUnavailableException('A local verification is already running. Try again when it finishes.');
    const c=this.delivery.candidateForVerification(plan.runId, plan.candidateCommit);
    const profile=this.profiles(c.sourceCheckout).find(p=>p.id===plan.profileId);
    if(!profile||c.ticketId!==plan.ticketId||c.revision!==plan.revision||binding!==this.binding(plan,profile)){
      throw new ConflictException('The test profile or approved candidate changed. Review a fresh plan.');
    }
    const running:Plan={...plan,status:'running',approvedAt:now()};
    const write=this.db.prepare("UPDATE verification_plans SET payload=?,status='running' WHERE id=? AND status='awaiting-approval'")
      .run(JSON.stringify(running),plan.id);
    if(Number(write.changes)!==1) throw new ConflictException('This approval was already consumed.');
    this.active=true;
    const start=Date.now();
    let result:SandboxResult;
    try{result=await runIsolated(profile,c.checkout,c.candidateCommit);}
    catch(e){
      const safe=e instanceof ConflictException||e instanceof BadRequestException;
      result={status:'blocked',exitCode:null,output:safe?e.message:'Could not verify or isolate the candidate; no test result is available.'};
    } finally {this.active=false;}
    const final:Plan={...running,...result,finishedAt:now(),durationMs:Date.now()-start};
    this.db.prepare("UPDATE verification_plans SET payload=?,status=? WHERE id=? AND status='running'")
      .run(JSON.stringify(final),final.status,plan.id);
    return final;
  }
}
