import { Body, Controller, Get, Header, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AccessGuard } from '../auth/auth.guard';
import { DeliveryService } from './delivery.service';

@Controller('delivery')
@UseGuards(AccessGuard)
export class DeliveryController {
  constructor(@Inject(DeliveryService) private readonly delivery: DeliveryService) {}
  @Get() @Header('Cache-Control', 'no-store')
  list(@Query('ticketId') ticketId: unknown) { return this.delivery.list(ticketId); }
  @Post('mappings') mapping(@Body() body: unknown) { return this.delivery.mapping(body); }
  @Post('estimates') estimate(@Body() body: unknown) { return this.delivery.estimate(body); }
  @Post('runs') proposal(@Body() body: unknown) { return this.delivery.proposal(body); }
  @Get('runs/:id') @Header('Cache-Control', 'no-store')
  run(@Param('id') id: string) { return this.delivery.run(id); }
  @Get('runs/:id/patch') @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="reviewed.patch"')
  patch(@Param('id') id: string) { return this.delivery.patch(id); }
  @Get('runs/:id/artifact') @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/markdown; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="delivery-qa.md"')
  artifact(@Param('id') id: string) { return this.delivery.artifact(id); }
  @Post('runs/:id/qa') qa(@Param('id') id: string, @Body() body: unknown) { return this.delivery.qa(id, body); }
  @Get('runs/:id/publications') @Header('Cache-Control', 'no-store')
  publications(@Param('id') id: string) { return this.delivery.publicationList(id); }
  @Post('runs/:id/publications')
  publicationPreview(@Param('id') id: string, @Body() body: unknown) { return this.delivery.publicationPreview(id,body); }
  @Post('runs/:id/publications/:publicationId/publish')
  publicationConfirm(@Param('id') id: string, @Param('publicationId') publicationId: string, @Body() body: unknown) {
    return this.delivery.publicationConfirm(id,publicationId,body);
  }
  @Post('runs/:id/build') build(@Param('id') id: string, @Body() body: unknown) { return this.delivery.build(id, body); }
}
