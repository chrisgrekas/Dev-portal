import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { assertSecureConfig, throttleLimit } from '../common/security';

@Module({
  imports: [
    JwtModule.registerAsync({
      global: true,
      useFactory: () => {
        assertSecureConfig(); // σε production: ποτέ το dev fallback
        return { secret: process.env.JWT_SECRET || 'dev-only-secret', signOptions: { expiresIn: '12h' } };
      },
    }),
    // Global rate limit ανά IP (το login έχει δικό του, πολύ αυστηρότερο, όριο).
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: () => throttleLimit() }]),
  ],
  controllers: [AuthController],
  // Σειρά: πρώτα rate limit, μετά αυθεντικοποίηση.
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AuthModule {}
