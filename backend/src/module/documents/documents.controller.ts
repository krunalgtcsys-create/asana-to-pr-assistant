import { Controller, Get, Inject, Param, Post, Query, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AccessGuard } from '../auth/auth.guard';
import { DocumentsService, type DocumentUpload, maxUploadBytes } from './documents.service';

type ResponseTarget = { setHeader(name: string, value: string): void; send(content: Buffer): void };

@Controller('documents')
@UseGuards(AccessGuard)
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  @Post('extract')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: maxUploadBytes, files: 1, fields: 0, parts: 2 } }))
  extract(@UploadedFile() file?: DocumentUpload) {
    return this.documents.extract(file);
  }

  @Get('tickets/:id/export')
  async export(@Param('id') id: string, @Query('format') format: unknown, @Res() res: ResponseTarget) {
    const value = await this.documents.export(id, format);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', value.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="ticket-scope.${value.extension}"`);
    res.send(value.content);
  }
}
