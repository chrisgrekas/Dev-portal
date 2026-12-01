import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { assertSecureConfig, throttleLimit } from '../common/security';

@Module({
  imports: [
    // global: true για να μπορει να παρει το JwtService και το AuthGuard χωρις να κανει import το module
    JwtModule.registerAsync({
      global: true,
      useFactory: () => {
        assertSecureConfig(); // σε production: ποτέ το dev fallback
        // το dev-only-secret ειναι ΜΟΝΟ για τοπικα, σε production το assertSecureConfig σκαει πριν φτασει εδω
        return { secret: process.env.JWT_SECRET || 'dev-only-secret', signOptions: { expiresIn: '12h' } };
      },
    }),
    // Global rate limit ανά IP (το login έχει δικό του, πολύ αυστηρότερο, όριο).
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: () => throttleLimit() }]),
  ],
  controllers: [AuthController],
  // Σειρά: πρώτα rate limit, μετά αυθεντικοποίηση.
  providers: [
    // APP_GUARD = τρεχει σε ΟΛΑ τα endpoints ολης της εφαρμογης, δεν χρειαζεται να το βαζεις σε καθε controller
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AuthModule {}
