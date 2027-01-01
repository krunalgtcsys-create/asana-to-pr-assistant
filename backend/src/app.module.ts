import { Controller, Get, Module } from '@nestjs/common';
import { TicketsModule } from './module/tickets/tickets.module';
import { AsanaModule } from './module/asana/asana.module';
import { AuthModule } from './module/auth/auth.module';

import { DeliveryModule } from './module/delivery/delivery.module';
import { ReviewModule } from './module/review/review.module';

import { DocumentsModule } from './module/documents/documents.module';

import { GithubModule } from './module/github/github.module';

import { CodingModule } from './module/coding/coding.module';

import { VerificationModule } from './module/verification/verification.module';

@Controller()
class HealthController {
  @Get('health') health() { return { ok: true, mode: 'local' }; }
}

@Module({ imports: [AuthModule, TicketsModule, AsanaModule, DeliveryModule, ReviewModule, DocumentsModule, GithubModule, CodingModule, VerificationModule], controllers: [HealthController] })
export class AppModule {}
