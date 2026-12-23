import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { RealtimeService } from './realtime.service';

/**
 * `EventSource` no envía cabeceras: el token llega en la URL. Se valida en un
 * guard porque, dentro del handler, los interceptores globales ya abrieron el
 * stream y el rechazo saldría como un evento con estado 200.
 */
@Injectable()
export class RealtimeTokenGuard implements CanActivate {
  constructor(private readonly realtimeService: RealtimeService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const { token } = request.query;
    if (typeof token !== 'string' || !token) {
      throw new UnauthorizedException('Token requerido');
    }

    const payload = await this.realtimeService.validateToken(token);
    if (!payload) {
      throw new UnauthorizedException('Token inválido o expirado');
    }

    request.user = payload;
    return true;
  }
}
