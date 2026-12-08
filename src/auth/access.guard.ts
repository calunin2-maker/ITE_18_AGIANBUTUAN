import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthService, Role } from './auth.service';

const rolesKey = Symbol('roles');
export const Roles = (...roles: Role[]) => SetMetadata(rolesKey, roles);

export type AuthenticatedRequest = {
  headers: { authorization?: string };
  user?: Awaited<ReturnType<AuthService['getActiveProfile']>>;
};

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException('Bearer token required');

    let subject: unknown;
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: unknown }>(token);
      subject = payload.sub;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    if (typeof subject !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(subject)) {
      throw new UnauthorizedException('Invalid token subject');
    }

    const user = await this.auth.getActiveProfile(subject);
    const allowed = this.reflector.getAllAndOverride<readonly string[]>(rolesKey, [
      context.getHandler(), context.getClass(),
    ]);
    if (allowed && !allowed.includes(user.role)) throw new ForbiddenException();
    request.user = user;
    return true;
  }
}
