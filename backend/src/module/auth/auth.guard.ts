import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { AuthService } from './auth.service';

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}
  canActivate(context: ExecutionContext) {
    const { headers } = context.switchToHttp().getRequest<{headers: {authorization?: string}}>();
    this.auth.requireAccess(headers.authorization);
    return true;
  }
}
