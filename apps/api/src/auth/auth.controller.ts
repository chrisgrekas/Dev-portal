import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Res, UnauthorizedException, ConflictException } from '@nestjs/common';
import { ApiCookieAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { IsEmail, IsIn, IsOptional, IsString, MinLength, MaxLength } from 'class-validator';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'crypto';
import * as bcrypt from 'bcryptjs';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { apiKeys, users } from '../db/schema';
import { CurrentUser, Principal, Public, Role, Roles } from './auth.decorators';
import { hashKey } from './auth.guard';
import { MAX } from '../common/limits';
import { loginThrottleLimit, SESSION_COOKIE, SESSION_TTL_MS, sessionCookieOptions } from '../common/security';

const ROLE_LIST: Role[] = ['admin', 'editor', 'viewer'];
// bcrypt hash τυχαίου κωδικού: για σύγκριση όταν το email δεν υπάρχει (ίδιος χρόνος απάντησης).
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 10);

class LoginDto {
  @ApiProperty({ example: 'admin@example.com' }) @IsEmail() email: string;
  @ApiProperty({ example: 'admin123' }) @IsString() @MaxLength(MAX.short) password: string;
}
class CreateUserDto {
  @ApiProperty() @IsEmail() email: string;
  @ApiProperty() @IsString() @MaxLength(MAX.short) @MinLength(8) password: string;
  @ApiPropertyOptional({ enum: ROLE_LIST }) @IsOptional() @IsIn(ROLE_LIST) role?: Role;
}
class CreateApiKeyDto {
  @ApiProperty({ example: 'myclaim-sync' }) @IsString() @MaxLength(MAX.short) name: string;
  @ApiPropertyOptional({ enum: ROLE_LIST, default: 'viewer' }) @IsOptional() @IsIn(ROLE_LIST) role?: Role;
}

@ApiTags('auth')
@Controller()
export class AuthController {
  constructor(@InjectDb() private db: DB, private jwt: JwtService) {}

  /**
   * Σύνδεση: το JWT μπαίνει σε HttpOnly cookie (δεν επιστρέφεται στο body, ώστε να μην το
   * φτάνει JavaScript). Αυστηρό rate limit ανά IP κατά του brute-force.
   */
  @Public() @Post('auth/login') @HttpCode(200)
  @Throttle({ default: { limit: () => loginThrottleLimit(), ttl: 60_000 } })
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const [u] = await this.db.select({ id: users.id, email: users.email, role: users.role, passwordHash: users.passwordHash })
      .from(users).where(eq(users.email, dto.email.toLowerCase()));
    // Πάντα ένα bcrypt.compare, ώστε ο χρόνος απάντησης να μη μαρτυρά αν υπάρχει το email.
    const ok = await bcrypt.compare(dto.password, u?.passwordHash ?? DUMMY_HASH);
    if (!u || !ok) throw new UnauthorizedException('Invalid credentials');
    const token = await this.jwt.signAsync({ sub: u.id, email: u.email, role: u.role });
    res.cookie(SESSION_COOKIE, token, { ...sessionCookieOptions(), maxAge: SESSION_TTL_MS });
    return { user: { id: u.id, email: u.email, role: u.role } };
  }

  /** Αποσύνδεση: σβήνει το session cookie. */
  @Public() @SkipThrottle() @Post('auth/logout') @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
  }

  @ApiCookieAuth() @Get('auth/me')
  me(@CurrentUser() p: Principal) {
    return p;
  }

  @ApiCookieAuth() @Roles('admin') @Post('users')
  async createUser(@Body() dto: CreateUserDto) {
    const email = dto.email.toLowerCase();
    const [exists] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (exists) throw new ConflictException('User exists');
    const [u] = await this.db.insert(users)
      .values({ email, passwordHash: await bcrypt.hash(dto.password, 10), role: dto.role ?? 'viewer' })
      .returning({ id: users.id, email: users.email, role: users.role });
    return u;
  }

  @ApiCookieAuth() @Roles('admin') @Get('users')
  listUsers() {
    return this.db.select({ id: users.id, email: users.email, role: users.role, createdAt: users.createdAt }).from(users);
  }

  /** Δημιουργεί API key. Το key επιστρέφεται ΜΟΝΟ μία φορά — στη βάση μένει μόνο το hash. */
  @ApiCookieAuth() @Roles('admin') @Post('api-keys')
  async createKey(@Body() dto: CreateApiKeyDto) {
    const key = 'dp_' + randomBytes(24).toString('hex');
    const [row] = await this.db.insert(apiKeys)
      .values({ name: dto.name, hashedKey: hashKey(key), role: dto.role ?? 'viewer' })
      .returning({ id: apiKeys.id, name: apiKeys.name, role: apiKeys.role });
    return { ...row, key, note: 'Store this key now — it will not be shown again.' };
  }

  @ApiCookieAuth() @Roles('admin') @Get('api-keys')
  listKeys() {
    return this.db.select({ id: apiKeys.id, name: apiKeys.name, role: apiKeys.role, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt }).from(apiKeys);
  }

  @ApiCookieAuth() @Roles('admin') @Delete('api-keys/:id')
  async deleteKey(@Param('id', ParseIntPipe) id: number) {
    await this.db.delete(apiKeys).where(eq(apiKeys.id, id));
    return { deleted: id };
  }
}
