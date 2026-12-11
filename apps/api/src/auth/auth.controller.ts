import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Patch, Post, Res, UnauthorizedException, ConflictException } from '@nestjs/common';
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
import { authorOf, CurrentUser, Principal, Public, Role, Roles } from './auth.decorators';
import { hashKey } from './auth.guard';
import { ChangeLogService } from '../common/changelog.service';
import { MAX } from '../common/limits';
import { loginThrottleLimit, SESSION_COOKIE, SESSION_TTL_MS, sessionCookieOptions } from '../common/security';

// οι ρολοι που υπαρχουν. admin = τα παντα, editor = γραφει, viewer = μονο βλεπει,
// sales = βλεπει + καταχωρει νεα αιτηματα πελατων
const ROLE_LIST: Role[] = ['admin', 'editor', 'viewer', 'sales'];
// bcrypt hash τυχαίου κωδικού: για σύγκριση όταν το email δεν υπάρχει (ίδιος χρόνος απάντησης).
// το hashSync τρεχει μια φορα μονο οταν ξεκιναει ο server, δεν πειραζει που ειναι sync
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 10);

// τι στελνει ο χρηστης στο login. αν λειπει καποιο πεδιο το ValidationPipe γυρναει 400 μονο του
class LoginDto {
  @ApiProperty({ example: 'admin@example.com' }) @IsEmail() email: string;
  @ApiProperty({ example: 'admin123' }) @IsString() @MaxLength(MAX.short) password: string;
}
// για να φτιαξει ο admin καινουργιο χρηστη. ο κωδικος πρεπει να ειναι τουλαχιστον 8 χαρακτηρες
class CreateUserDto {
  @ApiProperty() @IsEmail() email: string;
  @ApiProperty() @IsString() @MaxLength(MAX.short) @MinLength(8) password: string;
  @ApiPropertyOptional({ enum: ROLE_LIST }) @IsOptional() @IsIn(ROLE_LIST) role?: Role;
}
// για να αλλαξει ο admin τον ρολο ενος χρηστη
class UpdateUserRoleDto {
  @ApiProperty({ enum: ROLE_LIST }) @IsIn(ROLE_LIST) role: Role;
}
// για τα API keys που χρησιμοποιουν τα scripts (π.χ. το sync του myClaim)
class CreateApiKeyDto {
  @ApiProperty({ example: 'myclaim-sync' }) @IsString() @MaxLength(MAX.short) name: string;
  @ApiPropertyOptional({ enum: ROLE_LIST, default: 'viewer' }) @IsOptional() @IsIn(ROLE_LIST) role?: Role;
}

@ApiTags('auth')
@Controller()
export class AuthController {
  constructor(@InjectDb() private db: DB, private jwt: JwtService, private changes: ChangeLogService) {}

  /**
   * Σύνδεση: το JWT μπαίνει σε HttpOnly cookie (δεν επιστρέφεται στο body, ώστε να μην το
   * φτάνει JavaScript). Αυστηρό rate limit ανά IP κατά του brute-force.
   */
  @Public() @Post('auth/login') @HttpCode(200)
  @Throttle({ default: { limit: () => loginThrottleLimit(), ttl: 60_000 } })
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    // βαζουμε toLowerCase γιατι στην βαση τα emails ειναι ολα με μικρα
    const [u] = await this.db.select({ id: users.id, email: users.email, role: users.role, passwordHash: users.passwordHash })
      .from(users).where(eq(users.email, dto.email.toLowerCase()));
    // Πάντα ένα bcrypt.compare, ώστε ο χρόνος απάντησης να μη μαρτυρά αν υπάρχει το email.
    const ok = await bcrypt.compare(dto.password, u?.passwordHash ?? DUMMY_HASH);
    // ιδιο μυνημα και για λαθος email και για λαθος κωδικο, για να μην ξερει καποιος ποια emails υπαρχουν
    if (!u || !ok) {
      // ποτέ ο κωδικός. Μία εγγραφή και όταν το email δεν υπάρχει (entityId 0), ώστε και ο χρόνος να μένει ίδιος.
      await this.changes.log({ entityType: 'User', entityId: u?.id ?? 0, action: `login failed "${dto.email.toLowerCase()}"`, author: 'anonymous' });
      throw new UnauthorizedException('Invalid credentials');
    }
    await this.changes.log({ entityType: 'User', entityId: u.id, action: 'login', author: u.email });
    // το sub ειναι το id του χρηστη, μ αυτο τον βρισκουμε μετα στο guard
    const token = await this.jwt.signAsync({ sub: u.id, email: u.email, role: u.role });
    // το passthrough: true χρειαζεται για να μπορουμε να κανουμε return κανονικα και να το στελνει το nest
    res.cookie(SESSION_COOKIE, token, { ...sessionCookieOptions(), maxAge: SESSION_TTL_MS });
    return { user: { id: u.id, email: u.email, role: u.role } };
  }

  /** Αποσύνδεση: σβήνει το session cookie. */
  @Public() @SkipThrottle() @Post('auth/logout') @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    // πρεπει να δωσεις τα ιδια options (path κτλ) με οταν το εβαλες, αλιως ο browser δεν το σβηνει
    res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
  }

  // γυρναει ποιος εισαι (το χρησιμοποιει το frontend οταν ανοιγει η σελιδα)
  @ApiCookieAuth() @Get('auth/me')
  me(@CurrentUser() p: Principal) {
    return p;
  }

  @ApiCookieAuth() @Roles('admin') @Post('users')
  async createUser(@Body() dto: CreateUserDto, @CurrentUser() p: Principal) {
    const email = dto.email.toLowerCase();
    // πρωτα κοιταμε αν υπαρχει ηδη για να γυρισουμε 409 αντι για 500 απο την βαση
    const [exists] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (exists) throw new ConflictException('User exists');
    // το 10 ειναι τα rounds του bcrypt, οσο πιο μεγαλο τοσο πιο αργο (και πιο ασφαλες)
    const passwordHash = await bcrypt.hash(dto.password, 10);
    return this.db.transaction(async (tx) => {
      const [u] = await tx.insert(users)
        .values({ email, passwordHash, role: dto.role ?? 'viewer' })
        // ΠΟΤΕ δεν γυρναμε το passwordHash, για αυτο λεμε ακριβως ποια πεδια θελουμε
        .returning({ id: users.id, email: users.email, role: users.role });
      await this.changes.log({ entityType: 'User', entityId: u.id, action: `create "${u.email}" (${u.role})`, author: authorOf(p) }, tx);
      return u;
    });
  }

  /**
   * Αλλαγή ρόλου χρήστη. Ισχύει αμέσως, γιατί το guard διαβάζει τον ρόλο από τη βάση σε κάθε αίτημα.
   * Δεν επιτρέπεται να μείνει το σύστημα χωρίς κανέναν admin (409).
   */
  @ApiCookieAuth() @Roles('admin') @Patch('users/:id')
  async updateUserRole(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateUserRoleDto, @CurrentUser() p: Principal) {
    return this.db.transaction(async (tx) => {
      // κλειδωνουμε τους admins, ωστε δυο admins που υποβιβαζουν ο ενας τον αλλον ταυτοχρονα
      // να μην αφησουν το συστημα χωρις admin
      const admins = await tx.select({ id: users.id }).from(users).where(eq(users.role, 'admin')).for('update');
      const [u] = await tx.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, id));
      if (!u) throw new NotFoundException('User not found');
      if (u.role === 'admin' && dto.role !== 'admin' && admins.length <= 1) {
        throw new ConflictException('Cannot demote the last admin');
      }
      const [updated] = await tx.update(users).set({ role: dto.role }).where(eq(users.id, id))
        .returning({ id: users.id, email: users.email, role: users.role, createdAt: users.createdAt });
      if (u.role !== dto.role) {
        await this.changes.log({ entityType: 'User', entityId: id, action: `role "${updated.email}": ${u.role} → ${dto.role}`, author: authorOf(p) }, tx);
      }
      return updated;
    });
  }

  @ApiCookieAuth() @Roles('admin') @Get('users')
  listUsers() {
    return this.db.select({ id: users.id, email: users.email, role: users.role, createdAt: users.createdAt }).from(users);
  }

  /** Δημιουργεί API key. Το key επιστρέφεται ΜΟΝΟ μία φορά — στη βάση μένει μόνο το hash. */
  @ApiCookieAuth() @Roles('admin') @Post('api-keys')
  async createKey(@Body() dto: CreateApiKeyDto, @CurrentUser() p: Principal) {
    // το prefix dp_ ειναι για να καταλαβαινεις οτι ειναι key του dev portal
    const key = 'dp_' + randomBytes(24).toString('hex');
    const row = await this.db.transaction(async (tx) => {
      const [k] = await tx.insert(apiKeys)
        .values({ name: dto.name, hashedKey: hashKey(key), role: dto.role ?? 'viewer' })
        .returning({ id: apiKeys.id, name: apiKeys.name, role: apiKeys.role });
      await this.changes.log({ entityType: 'ApiKey', entityId: k.id, action: `create "${k.name}" (${k.role})`, author: authorOf(p) }, tx);
      return k;
    });
    return { ...row, key, note: 'Store this key now — it will not be shown again.' };
  }

  @ApiCookieAuth() @Roles('admin') @Get('api-keys')
  listKeys() {
    return this.db.select({ id: apiKeys.id, name: apiKeys.name, role: apiKeys.role, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt }).from(apiKeys);
  }

  @ApiCookieAuth() @Roles('admin') @Delete('api-keys/:id')
  // το ParseIntPipe μετατρεπει το :id σε number και αν δεν ειναι νουμερο γυρναει 400
  async deleteKey(@Param('id', ParseIntPipe) id: number, @CurrentUser() p: Principal) {
    await this.db.transaction(async (tx) => {
      const [k] = await tx.delete(apiKeys).where(eq(apiKeys.id, id)).returning({ name: apiKeys.name });
      if (k) await this.changes.log({ entityType: 'ApiKey', entityId: id, action: `delete "${k.name}"`, author: authorOf(p) }, tx);
    });
    return { deleted: id };
  }
}
