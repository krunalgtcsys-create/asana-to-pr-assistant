import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Post, Res } from '@nestjs/common';
import { AuthService, REFRESH_TTL } from './auth.service';

const COOKIE = 'asana_refresh';
type CookieResponse = { setHeader(name: string, value: string): void };
function readCookie(raw: string | undefined) {
  const list = (raw ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(COOKIE + '='));
  return list.length === 1 ? list[0].slice(COOKIE.length + 1) : '';
}
function setCookie(res: CookieResponse, value: string, age: number) {
  const secure = process.env.ASANA_SECURE_COOKIES === 'true' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Max-Age=${age}; Path=/api/auth; HttpOnly; SameSite=Strict${secure}`);
}

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}
  @Post('login') @HttpCode(200) @Header('Cache-Control', 'no-store')
  login(@Body() body: unknown, @Res({ passthrough: true }) res: CookieResponse) {
    const issued = this.auth.login(body);
    setCookie(res, issued.refreshToken, REFRESH_TTL);
    return issued.result;
  }
  @Post('refresh') @HttpCode(200) @Header('Cache-Control', 'no-store')
  refresh(@Headers('cookie') cookie: string | undefined, @Res({ passthrough: true }) res: CookieResponse) {
    const issued = this.auth.refresh(readCookie(cookie));
    setCookie(res, issued.refreshToken, REFRESH_TTL);
    return issued.result;
  }
  @Post('logout') @HttpCode(204) @Header('Cache-Control', 'no-store')
  logout(@Headers('cookie') cookie: string | undefined, @Res({ passthrough: true }) res: CookieResponse) {
    this.auth.logout(readCookie(cookie));
    setCookie(res, '', 0);
  }
  @Get('me') @Header('Cache-Control', 'no-store')
  me(@Headers('authorization') authorization: string | undefined) {
    return this.auth.requireAccess(authorization);
  }
}
