import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { Database } from '../database';
import { hashPassword, verifyPassword } from './password';

export type Role = 'Tourist' | 'Provider' | 'Administrator';

function fields(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Expected a JSON object');
  }
  return body as Record<string, unknown>;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new BadRequestException(`${field} must contain 1 to ${max} characters`);
  }
  return value.trim();
}

function credentials(input: Record<string, unknown>, minPassword: number) {
  const email = text(input.email, 'email', 255).toLowerCase();
  if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new BadRequestException('Provide a valid email address');
  }
  const password = input.password;
  if (typeof password !== 'string' || password.length < minPassword || password.length > 128) {
    throw new BadRequestException(`password must contain ${minPassword} to 128 characters`);
  }
  return { email, password };
}

const profileSelect = {
  id: true, firstName: true, lastName: true, email: true, isActive: true,
  role: { select: { name: true } },
  provider: { select: { id: true, businessName: true } },
} satisfies Prisma.UserSelect;

type Profile = Prisma.UserGetPayload<{ select: typeof profileSelect }>;

function publicProfile({ isActive: _isActive, role, ...profile }: Profile) {
  return { ...profile, role: role.name };
}

@Injectable()
export class AuthService {
  constructor(private readonly database: Database, private readonly jwt: JwtService) {}

  async register(body: unknown) {
    const input = fields(body);
    const { email, password } = credentials(input, 15);
    const role = input.role === undefined ? 'Tourist' : input.role;
    if (role !== 'Tourist' && role !== 'Provider') {
      throw new BadRequestException('Registration supports Tourist and Provider accounts');
    }
    const firstName = text(input.firstName, 'firstName', 100);
    const lastName = text(input.lastName, 'lastName', 100);
    const provider = role === 'Provider'
      ? { create: { businessName: text(input.businessName, 'businessName', 150) } }
      : undefined;

    try {
      const user = await this.database.user.create({
        data: {
          email, firstName, lastName, provider,
          passwordHash: await hashPassword(password),
          role: { connect: { name: role } },
        },
        select: profileSelect,
      });
      return publicProfile(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('An account already uses that email address');
      }
      throw error;
    }
  }

  async login(body: unknown) {
    const { email, password } = credentials(fields(body), 1);
    const user = await this.database.user.findUnique({
      where: { email }, select: { ...profileSelect, passwordHash: true },
    });
    const valid = await verifyPassword(password, user?.passwordHash);
    if (!user?.isActive || !valid) throw new UnauthorizedException('Invalid email or password');
    const { passwordHash: _passwordHash, ...profile } = user;
    return { accessToken: await this.jwt.signAsync({ sub: user.id }), user: publicProfile(profile) };
  }

  async getActiveProfile(id: string) {
    const user = await this.database.user.findUnique({ where: { id }, select: profileSelect });
    if (!user?.isActive) throw new UnauthorizedException('Account unavailable');
    return publicProfile(user);
  }
}
