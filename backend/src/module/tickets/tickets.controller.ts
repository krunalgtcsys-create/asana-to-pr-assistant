import { Body, Controller, Get, Header, Inject, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AccessGuard } from '../auth/auth.guard';
import { createDto, paginationDto, revisionDto, scopeDto } from './dto/ticket.dto';
import { TicketsService } from './tickets.service';

@Controller('tickets')
@UseGuards(AccessGuard)
export class TicketsController {
  constructor(@Inject(TicketsService) private readonly service: TicketsService) {}
  @Get() @Header('Cache-Control', 'no-store') all(@Query() query: unknown) { return this.service.list(paginationDto(query)); }
  @Post() create(@Body() body: unknown) { return this.service.create(createDto(body)); }
  @Get(':id') @Header('Cache-Control', 'no-store') one(@Param('id') id: string) { return this.service.get(id); }
  @Post(':id/analyze') draft(@Param('id') id: string, @Body() body: unknown) {
    return this.service.analyze(id, revisionDto(body));
  }
  @Put(':id/scope') edit(@Param('id') id: string, @Body() body: unknown) {
    return this.service.save(id, revisionDto(body), scopeDto(body));
  }
  @Post(':id/approve') approve(@Param('id') id: string, @Body() body: unknown) {
    return this.service.approve(id, revisionDto(body));
  }
  @Get(':id/export')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Type', 'text/markdown; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="ticket-scope.md"')
  export(@Param('id') id: string) { return this.service.export(id); }
}
