import { Body, Controller, Get, Header, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { AccessGuard } from '../auth/auth.guard';
import { AsanaService, obj } from './asana.service';
@Controller('asana')
@UseGuards(AccessGuard)
export class AsanaController {
  constructor(@Inject(AsanaService) private service: AsanaService) {}
  @Get('status') @Header('Cache-Control','no-store') status(){ return this.service.status(); }
  @Post('preview') preview(@Body() data: unknown){return this.service.preview(obj(data).taskId);}
  @Post('import') import(@Body() data: unknown){return this.service.import(obj(data).taskId,obj(data).previewId);}
  @Post('tickets/:id/sync') sync(@Param('id') id: string,@Body() data: unknown){return this.service.sync(id,obj(data).revision,obj(data).previewId);}
  @Get('tickets/:id') @Header('Cache-Control','no-store') history(@Param('id') id:string){return this.service.history(id);}
  @Post('tickets/:id/comments') draft(@Param('id') id:string,@Body() data: unknown){return this.service.draft(id,obj(data).revision,obj(data).text);}
  @Post('comments/:id/send') send(@Param('id') id:string,@Body() data: unknown){return this.service.send(id,obj(data).revision);}
}
