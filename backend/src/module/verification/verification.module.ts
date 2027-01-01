import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { VerificationController } from './verification.controller';
import { VerificationService } from './verification.service';
@Module({imports:[AuthModule,DeliveryModule],controllers:[VerificationController],providers:[VerificationService]})
export class VerificationModule {}
