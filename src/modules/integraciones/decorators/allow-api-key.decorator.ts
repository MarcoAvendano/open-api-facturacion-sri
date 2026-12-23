import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiSecurity } from '@nestjs/swagger';

export const ALLOW_API_KEY = 'allowApiKey';

/**
 * Permite entrar a la ruta con una API key; sin esto la key recibe 403.
 * Ojo: si la ruta maneja comprobantes, debe hacer cumplir
 * `user.apiKey.ambiente`.
 */
export const AllowApiKey = () =>
  applyDecorators(SetMetadata(ALLOW_API_KEY, true), ApiSecurity('API-Key'));
