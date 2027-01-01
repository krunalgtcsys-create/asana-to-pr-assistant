import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AccessGuard } from './auth.guard';
import { AuthService } from './auth.service';

@Module({ controllers: [AuthController], providers: [AuthService, AccessGuard], exports: [AuthService, AccessGuard] })
export class AuthModule {}
