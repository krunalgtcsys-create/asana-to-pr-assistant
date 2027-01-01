import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TicketsService } from '../tickets/tickets.service';

export function obj(value: unknown): Record<string, unknown> {
  return value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
function gid(value: unknown): string {
  if(typeof value!=='string' || !/^\d{1,24}$/.test(value)) throw new BadRequestException('Enter an Asana task ID, not a URL.');
  return value;
}
function revision(value: unknown): number {
  if(typeof value!=='number' || !Number.isSafeInteger(value) || value<1) throw new BadRequestException('A current revision is required.');
  return value;
}
function raw(value: unknown){return typeof value==='string'? value : '';}
type Preview={taskId:string;title:string;description:string;comments:string;project:string;projectId:string;sourceUrl:string};
type PreviewEntry={view:Preview;digest:string;expires:number};
type Action={id:string;ticketId:string;taskId:string;sourceUrl:string;text:string;revision:number;createdAt:string;status:string;remoteId:string|null};

@Injectable()
export class AsanaService implements OnModuleDestroy {
  private readonly db:DatabaseSync;
  private readonly previews=new Map<string,PreviewEntry>();
  constructor(@Inject(TicketsService) private readonly tickets:TicketsService){
    const file=process.env.ASANA_DB_PATH ?? resolve(process.cwd(),'.data','tickets.sqlite');
    const database=file===':memory:' ? file : resolve(file)+'.asana';
    if(database!==':memory:') mkdirSync(dirname(database),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(database);
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS asana_comment_actions (
      id TEXT PRIMARY KEY, ticketId TEXT NOT NULL, taskId TEXT NOT NULL, sourceUrl TEXT NOT NULL,
      text TEXT NOT NULL, revision INTEGER NOT NULL, createdAt TEXT NOT NULL,
      status TEXT NOT NULL, remoteId TEXT, UNIQUE(ticketId,revision,text)
      );`);
  }
  onModuleDestroy(){this.db.close();}
  private config(){
    const allowedProjects=(process.env.ASANA_ALLOWED_PROJECTS??'').split(',').map(x=>x.trim()).filter(x=>/^\d{1,24}$/.test(x));
    const pat=(process.env.ASANA_PAT??'').trim();
    return {allowedProjects,pat,readEnabled:!!pat && allowedProjects.length>0,writeEnabled:!!pat && allowedProjects.length>0 && process.env.ASANA_ALLOW_WRITE==='true'};
  }
  status(){const {pat:_,...safe}=this.config();return safe;}
  private async request(path:string, method='GET', data?:unknown){
    const config=this.config();
    if(!config.readEnabled || (method!=='GET' && !config.writeEnabled)) throw new ServiceUnavailableException('Asana access is not configured for this action.');
    const res=await fetch('https://app.asana.com/api/1.0'+path,{
      method,body:data===undefined?undefined:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Bearer '+config.pat,Accept:'application/json','Content-Type':'application/json'},
    });
    if(!res.ok){
      if(res.status===429) throw new ServiceUnavailableException('Asana rate limit reached. Retry later.');
      if(res.status===401 || res.status===403 || res.status===404) throw new ForbiddenException('Asana did not grant access to the requested record.');
      throw new ServiceUnavailableException('Asana could not complete the request.');
    }
    return obj(await res.json());
  }
  private async readTask(taskId:string){
    const task=obj((await this.request('/tasks/'+taskId+'?opt_fields=gid,name,notes,projects.gid,projects.name')).data);
    if(raw(task.gid)!==taskId) throw new ServiceUnavailableException('Asana returned an unexpected task.');
    const allowed=this.config().allowedProjects;
    const project=(Array.isArray(task.projects)?task.projects.map(obj):[]).find(p=>allowed.includes(raw(p.gid)));
    if(!project) throw new ForbiddenException('This task is outside the configured Asana projects.');
    const stories:Record<string,unknown>[]=[];
    let offset='';
    for(let page=0;page<4;page++){
      const q=new URLSearchParams({limit:'100',opt_fields:'gid,resource_subtype,text,created_at,created_by.name'});
      if(offset) q.set('offset',offset);
      const result=await this.request('/tasks/'+taskId+'/stories?'+q.toString());
      if(!Array.isArray(result.data)) throw new ServiceUnavailableException('Unable to read Asana comments.');
      stories.push(...result.data.map(obj).filter(s=>s.resource_subtype==='comment_added'));
      offset=raw(obj(result.next_page).offset);
      if(!offset) break;
      if(page===3) throw new ServiceUnavailableException('Too many activity pages for a complete snapshot. Use manual intake.');
    }
    const comments=stories.map(s=>[raw(s.created_at),raw(obj(s.created_by).name),raw(s.text)].join(' · ')).join('\n\n');
    const title=raw(task.name).trim(), description=raw(task.notes).trim() || '(No description in Asana.)';
    const projectTitle=raw(project.name).trim() || 'Asana project';
    if(!title || title.length>200 || description.length>12000 || comments.length>16000 || projectTitle.length>120) {
      throw new BadRequestException('This Asana task exceeds local import limits. Use a reviewed manual excerpt instead.');
    }
    const sourceUrl='https://app.asana.com/0/'+raw(project.gid)+'/'+taskId;
    const view={taskId,title,description,comments,project:projectTitle,projectId:raw(project.gid),sourceUrl};
    const digest=createHash('sha256').update(JSON.stringify(view)).digest('hex');
    return {view,digest};
  }
  async preview(task:unknown){
    const taskId=gid(task);
    const next=await this.readTask(taskId);
    const now=Date.now();
    for(const [id, entry] of this.previews) if(entry.expires<now || this.previews.size>=30) this.previews.delete(id);
    const previewId=randomUUID();
    this.previews.set(previewId,{...next,expires:now+300000});
    return {...next.view,previewId};
  }
  private take(id:unknown,taskId:string){
    if(typeof id!=='string') throw new BadRequestException('Preview the Asana task before continuing.');
    const entry=this.previews.get(id);
    if(!entry || entry.expires<Date.now() || entry.view.taskId!==taskId) throw new ConflictException('The preview is stale. Preview this task again.');
    if(!this.config().allowedProjects.includes(entry.view.projectId)) throw new ForbiddenException('This project is no longer configured.');
    this.previews.delete(id);
    return entry;
  }
  import(task:unknown,previewId:unknown){
    const taskId=gid(task), entry=this.take(previewId,taskId);
    return this.tickets.importAsana(taskId,entry.view.sourceUrl,entry.digest,entry.view);
  }
  sync(ticketId:string,rev:unknown,previewId:unknown){
    const link=this.tickets.asanaLink(ticketId);
    if(!link) throw new NotFoundException('No Asana task is linked.');
    const entry=this.take(previewId,link.taskId);
    return this.tickets.syncAsana(ticketId,revision(rev),entry.digest,entry.view);
  }
  history(ticketId:string){
    this.tickets.get(ticketId);
    const link=this.tickets.asanaLink(ticketId);
    if(!link) return null;
    return {taskId:link.taskId,sourceUrl:link.sourceUrl,
      actions:this.db.prepare('SELECT * FROM asana_comment_actions WHERE ticketId=? ORDER BY createdAt DESC LIMIT 25').all(ticketId)};
  }
  draft(ticketId:string,reviewed:unknown,body:unknown){
    const ticket=this.tickets.get(ticketId), link=this.tickets.asanaLink(ticketId), rev=revision(reviewed);
    if(!link) throw new NotFoundException('Link a reviewed Asana task before preparing an outgoing comment.');
    if(ticket.revision!==rev) throw new ConflictException('Review the current ticket revision before preparing a comment.');
    const text=raw(body).trim();
    if(!text || text.length>3000) throw new BadRequestException('An outgoing comment must have between 1 and 3000 characters.');
    this.db.prepare("INSERT OR IGNORE INTO asana_comment_actions(id,ticketId,taskId,sourceUrl,text,revision,createdAt,status) VALUES(?,?,?,?,?,?,?,'draft')")
      .run(randomUUID(),ticketId,link.taskId,link.sourceUrl,text,rev,new Date().toISOString());
    return this.db.prepare('SELECT * FROM asana_comment_actions WHERE ticketId=? AND revision=? AND text=?').get(ticketId,rev,text);
  }
  private action(id:string){
    const x=this.db.prepare('SELECT * FROM asana_comment_actions WHERE id=?').get(id) as Action|undefined;
    if(!x) throw new NotFoundException('Comment draft not found.');
    return x;
  }
  async send(id:string,approved:unknown){
    const expected=revision(approved), action=this.action(id);
    if(action.revision!==expected) throw new ConflictException('The confirmation does not match the prepared comment.');
    if(action.status==='sent') return action;
    if(action.status!=='draft') throw new ConflictException('The send outcome needs verification in Asana. Do not resend from this draft.');
    if(!this.config().writeEnabled) throw new ServiceUnavailableException('Asana writes are disabled.');
    const link=this.tickets.asanaLink(action.ticketId);
    if(!link || link.taskId!==action.taskId || this.tickets.get(action.ticketId).revision!==expected){
      throw new ConflictException('The ticket changed. Prepare and approve a new comment.');
    }
    const latest=await this.readTask(action.taskId);
    if(latest.digest!==link.fingerprint || this.tickets.get(action.ticketId).revision!==expected){
      throw new ConflictException('Asana or the local ticket changed. Review and sync first.');
    }
    const locked=this.db.prepare("UPDATE asana_comment_actions SET status='sending' WHERE id=? AND status='draft'").run(id);
    if(locked.changes!==1) throw new ConflictException('This draft already has a send attempt.');
    try{
      const result=obj((await this.request('/tasks/'+action.taskId+'/stories','POST',{data:{text:action.text}})).data);
      const remoteId=gid(result.gid);
      this.db.prepare("UPDATE asana_comment_actions SET status='sent',remoteId=? WHERE id=?").run(remoteId,id);
      return this.action(id);
    }catch{
      this.db.prepare("UPDATE asana_comment_actions SET status='uncertain' WHERE id=?").run(id);
      throw new ServiceUnavailableException('The send result could not be verified. Check the linked Asana task before any new attempt.');
    }
  }
}
