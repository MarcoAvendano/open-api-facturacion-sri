import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '../../auth/decorators/public.decorator';
import { JwtPayload } from '../../auth/dto/auth.dto';
import { ApiKeysService } from '../api-keys.service';
import { ALLOW_API_KEY } from '../decorators/allow-api-key.decorator';

/**
 * Autentica `X-API-Key`. Va antes de JwtAuthGuard; sin la cabecera no hace
 * nada. Las rutas quedan cerradas a las keys salvo las marcadas.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeysService: ApiKeysService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: JwtPayload }>();
    const key = request.headers['x-api-key'] as string | undefined;

    if (
      key === undefined ||
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)
    ) {
      return true;
    }
    if (request.headers.authorization !== undefined) {
      throw new UnauthorizedException(
        'Usa X-API-Key o Authorization, no ambas',
      );
    }

    request.user = await this.apiKeysService.authenticate(key);

    if (!this.reflector.getAllAndOverride<boolean>(ALLOW_API_KEY, targets)) {
      throw new ForbiddenException('Esta ruta no admite API keys');
    }
    return true;
  }
}
