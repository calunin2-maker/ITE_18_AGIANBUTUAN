import { Body, Controller, Get, HttpCode, Module, Post, Req, UseGuards } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { DatabaseModule } from '../database';
import { AccessGuard, AuthenticatedRequest } from './access.guard';
import { AuthService } from './auth.service';

@Controller('auth')
class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @UseGuards(ThrottlerGuard)
  register(@Body() body: unknown) {
    return this.auth.register(body);
  }

  @Post('login')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  login(@Body() body: unknown) {
    return this.auth.login(body);
  }

  @Get('me')
  @UseGuards(AccessGuard)
  me(@Req() request: AuthenticatedRequest) {
    return request.user;
  }
}

@Module({
  imports: [
    DatabaseModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }]),
    JwtModule.registerAsync({
      useFactory: () => {
        const secret = process.env.JWT_SECRET;
        if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) {
          throw new Error('JWT_SECRET must be a randomly generated 64-character hex string');
        }
        return {
          secret,
          signOptions: { algorithm: 'HS256', issuer: 'agianbutuan', expiresIn: '1h' },
          verifyOptions: { algorithms: ['HS256'], issuer: 'agianbutuan' },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, AccessGuard],
  exports: [AccessGuard, AuthService, JwtModule],
})
export class AuthModule {}
