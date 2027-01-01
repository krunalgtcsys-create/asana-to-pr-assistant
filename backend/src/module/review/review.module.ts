import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, Module, OnModuleDestroy, Param, Post, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AccessGuard } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { TicketsModule } from '../tickets/tickets.module';
import { TicketsService } from '../tickets/tickets.service';

type Row={id:string; revision:number; createdAt:string; payload:string};
function field(value:unknown, name:string, max=3000, required=true){
  if(typeof value!=='string' || value.trim().length>max || (required && !value.trim()))
    throw new BadRequestException('Provide '+name+' ('+(required?'1':'0')+'–'+max+' characters).');
  return value.trim();
}
function input(value:unknown):Record<string,unknown>{
  return value && typeof value==='object' && !Array.isArray(value)? value as Record<string,unknown> : {};
}
@Injectable()
export class ReviewService implements OnModuleDestroy {
  private readonly db:DatabaseSync;
  constructor(@Inject(TicketsService) private readonly tickets:TicketsService){
    const base=process.env.ASANA_DB_PATH??resolve(process.cwd(),'.data','tickets.sqlite');
    const file=base===':memory:'?base:resolve(base)+'.review.sqlite';
    if(file!==':memory:')mkdirSync(dirname(file),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS review_records (id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, revision INTEGER NOT NULL,
        type TEXT NOT NULL, createdAt TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS review_single_closeout ON review_records(ticket_id,revision) WHERE type='closeout';
      CREATE TRIGGER IF NOT EXISTS no_review_update BEFORE UPDATE ON review_records BEGIN SELECT RAISE(ABORT,'Review records are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS no_review_delete BEFORE DELETE ON review_records BEGIN SELECT RAISE(ABORT,'Review records are immutable'); END;`);
  }
  onModuleDestroy(){this.db.close();}
  private list(id:string,type:string){
    return (this.db.prepare('SELECT id,revision,createdAt,payload FROM review_records WHERE ticket_id=? AND type=? ORDER BY rowid DESC LIMIT 100').all(id,type) as Row[])
      .map(({payload,...metadata})=>({...metadata,...JSON.parse(payload)}));
  }
  get(id:string){this.tickets.get(id);return {feedback:this.list(id,'feedback'),closeouts:this.list(id,'closeout')};}
  private store(id:string,type:'feedback'|'closeout',revision:number,payload:object){
    const out={id:randomUUID(),revision,createdAt:new Date().toISOString(),...payload};
    const inserted=this.db.prepare('INSERT OR IGNORE INTO review_records(id,ticket_id,revision,type,createdAt,payload) VALUES(?,?,?,?,?,?)')
      .run(out.id,id,revision,type,out.createdAt,JSON.stringify(payload));
    if(inserted.changes!==1)throw new ConflictException('A closeout for this revision is already recorded.');
    return out;
  }
  private revision(id:string,value:unknown){
    const data=input(value), ticket=this.tickets.get(id);
    if(data.revision!==ticket.revision)throw new ConflictException('Reload the current ticket revision.');
    return {data,ticket};
  }
  feedback(id:string,value:unknown){
    const {data,ticket}=this.revision(id,value);
    if(data.kind!=='bug' && data.kind!=='new-scope' && data.kind!=='clarify')throw new BadRequestException('Choose bug, new scope, or clarification.');
    if(data.kind==='bug' && ticket.approvedRevision!==ticket.revision)throw new ConflictException('Approve a baseline first to classify a bug against scope.');
    return this.store(id,'feedback',ticket.revision,{kind:data.kind,text:field(data.text,'feedback'),evidence:field(data.evidence,'evidence',1500)});
  }
  closeout(id:string,value:unknown){
    const {data,ticket}=this.revision(id,value);
    if(ticket.approvedRevision!==ticket.revision)throw new ConflictException('Closeout requires the current approved scope.');
    if(typeof data.actualMinutes!=='number' || !Number.isInteger(data.actualMinutes) || data.actualMinutes<1 || data.actualMinutes>1000000)
      throw new BadRequestException('Enter actual effort in whole minutes.');
    return this.store(id,'closeout',ticket.revision,{actualMinutes:data.actualMinutes,
      acceptanceEvidence:field(data.acceptanceEvidence,'acceptance evidence'),
      lessons:field(data.lessons??'','lessons',3000,false)});
  }
}
@Controller('review') @UseGuards(AccessGuard)
class ReviewController {
  constructor(@Inject(ReviewService) private readonly review:ReviewService){}
  @Get(':id') read(@Param('id') id:string){return this.review.get(id);}
  @Post(':id/feedback') feedback(@Param('id') id:string,@Body() body:unknown){return this.review.feedback(id,body);}
  @Post(':id/closeout') closeout(@Param('id') id:string,@Body() body:unknown){return this.review.closeout(id,body);}
}
@Module({imports:[AuthModule,TicketsModule],controllers:[ReviewController],providers:[ReviewService]})
export class ReviewModule {}
