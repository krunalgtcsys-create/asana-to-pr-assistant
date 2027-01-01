import { Body, Controller, Get, Header, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AccessGuard } from '../auth/auth.guard';
import { VerificationService } from './verification.service';
@Controller('verification')
@UseGuards(AccessGuard)
export class VerificationController {
  constructor(@Inject(VerificationService) private readonly verification: VerificationService){}
  @Get('profiles') @Header('Cache-Control','no-store')
  list(@Query('runId') runId: unknown,@Query('candidateCommit') candidateCommit: unknown){
    return this.verification.available(runId,candidateCommit);
  }
  @Post('plan') @Header('Cache-Control','no-store')
  plan(@Body() body:unknown){return this.verification.plan(body);}
  @Get('plans') @Header('Cache-Control','no-store')
  history(@Query('runId') runId:unknown,@Query('candidateCommit') candidateCommit:unknown){
    return this.verification.history(runId,candidateCommit);
  }
  @Get('plans/:id') @Header('Cache-Control','no-store')
  get(@Param('id') id:string){return this.verification.get(id);}
  @Post('plans/:id/run') @Header('Cache-Control','no-store')
  start(@Param('id') id:string,@Body() body:unknown){return this.verification.start(id,body);}
}
