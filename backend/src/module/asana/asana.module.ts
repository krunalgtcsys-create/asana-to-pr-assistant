import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TicketsModule } from '../tickets/tickets.module';
import { AsanaController } from './asana.controller';
import { AsanaService } from './asana.service';

@Module({imports:[AuthModule,TicketsModule],controllers:[AsanaController],providers:[AsanaService]})
export class AsanaModule {}
