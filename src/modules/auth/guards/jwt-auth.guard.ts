import { Injectable, ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import type { JwtPayload } from '../dto/auth.dto';

/**
 * Guard JWT global. Protege todos los endpoints por defecto.
 * Use @Public() para marcar rutas que no requieren autenticación.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    // Verificar si la ruta está marcada como pública
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    // Solo ApiKeyGuard, que corre antes, pudo dejar este usuario
    const { user } = context.switchToHttp().getRequest<{ user?: JwtPayload }>();
    if (user?.apiKey) {
      return true;
    }

    return super.canActivate(context);
  }
}
