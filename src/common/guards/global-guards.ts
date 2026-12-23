import type { Provider } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from '../../modules/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../modules/auth/guards/roles.guard';
import { ApiKeyGuard } from '../../modules/integraciones/guards/api-key.guard';
import { ApiKeyThrottlerGuard } from './api-key-throttler.guard';

/**
 * Guards globales en orden de ejecución. ApiKeyGuard va primero: JwtAuthGuard
 * y el límite de peticiones leen el usuario que deja.
 */
export const GLOBAL_GUARDS: Provider[] = [
  ApiKeyGuard,
  // Protege todos los endpoints excepto @Public()
  JwtAuthGuard,
  RolesGuard,
  ApiKeyThrottlerGuard,
].map((useClass) => ({ provide: APP_GUARD, useClass }));
