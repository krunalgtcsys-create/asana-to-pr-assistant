import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TicketsModule } from '../tickets/tickets.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

@Module({ imports: [AuthModule, TicketsModule], controllers: [DocumentsController], providers: [DocumentsService] })
export class DocumentsModule {}
