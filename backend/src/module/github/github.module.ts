import { Body, Controller, ForbiddenException, Get, Header, Module, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessGuard } from '../auth/auth.guard';
import { branchRef, githubUrl, input } from '../delivery/delivery.dto';

export function githubAllowlist(){
  return (process.env.ASANA_GITHUB_REPOS??'').split(',').map(x=>x.trim().toLowerCase())
    .filter(x=>/^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(x));
}

export async function verifyGithubBranch(body:unknown){
  const data=input(body), url=githubUrl(data.url), branch=branchRef(data.branch??'main');
  const slug=url.slice('https://github.com/'.length);
  if(!githubAllowlist().includes(slug))throw new ForbiddenException('Add this exact owner/repository to the local GitHub allowlist first.');
  const headers:Record<string,string>={Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
  const token=process.env.ASANA_GITHUB_TOKEN?.trim();
  if(token)headers.Authorization='Bearer '+token;
  async function get(path:string){
    try{
      const res=await fetch('https://api.github.com/repos/'+slug+path,{
        headers,redirect:'error',signal:AbortSignal.timeout(10000)
      });
      if(res.status===403 || res.status===404 || res.status===401)throw new ForbiddenException('GitHub did not grant read access to the repository or branch.');
      if(!res.ok)throw new ServiceUnavailableException('GitHub could not verify the branch right now.');
      return input(await res.json());
    }catch(e){
      if(e instanceof ForbiddenException || e instanceof ServiceUnavailableException)throw e;
      throw new ServiceUnavailableException('GitHub branch verification did not complete.');
    }
  }
  const repository=await get('');
  if(typeof repository.full_name!=='string' || repository.full_name.toLowerCase()!==slug)throw new ForbiddenException('GitHub returned a different repository.');
  const dataBranch=await get('/branches/'+encodeURIComponent(branch));
  if(dataBranch.name!==branch)throw new ForbiddenException('GitHub returned a different branch.');
  const baseCommit=input(dataBranch.commit).sha;
  if(typeof baseCommit!=='string' || !/^[a-f0-9]{40}$/.test(baseCommit))throw new ServiceUnavailableException('GitHub did not return a valid commit.');
  return {url,branch,baseCommit,private:repository.private===true};
}

@Controller('github') @UseGuards(AccessGuard)
class GithubController{
  @Get('status') @Header('Cache-Control','no-store') status(){return {enabled:githubAllowlist().length>0};}
  @Post('preview') preview(@Body() value:unknown){return verifyGithubBranch(value);}
}
@Module({imports:[AuthModule],controllers:[GithubController]})
export class GithubModule{}
