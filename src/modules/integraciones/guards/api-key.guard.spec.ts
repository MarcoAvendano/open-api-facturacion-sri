/* eslint-disable @typescript-eslint/unbound-method -- solo metadatos */
import {
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Public } from '../../auth/decorators/public.decorator';
import { UserRole, type JwtPayload } from '../../auth/dto/auth.dto';
import type { ApiKeysService } from '../api-keys.service';
import { AllowApiKey } from '../decorators/allow-api-key.decorator';
import { ApiKeyGuard } from './api-key.guard';

class Rutas {
  @AllowApiKey()
  permitida() {}

  cerrada() {}

  @Public()
  publica() {}
}

@AllowApiKey()
class Abierta {
  ruta() {}
}

@SetMetadata('isPublic', true)
class Publica {
  ruta() {}
}

describe('ApiKeyGuard', () => {
  const user: JwtPayload = {
    sub: 'key-1',
    email: '',
    rol: UserRole.USER,
    tenantId: 'tenant-1',
    apiKey: { id: 'key-1', ambiente: '1' as never },
  };
  const authenticate = jest.fn();
  const guard = new ApiKeyGuard(new Reflector(), {
    authenticate,
  } as unknown as ApiKeysService);

  const run = (
    headers: Record<string, string>,
    handler: () => void = Rutas.prototype.permitida,
    clase: new () => unknown = Rutas,
  ) => {
    const request: { headers: typeof headers; user?: JwtPayload } = {
      headers,
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => handler,
      getClass: () => clase,
    } as unknown as ExecutionContext;
    return { request, result: guard.canActivate(context) };
  };

  beforeEach(() => {
    authenticate.mockReset().mockResolvedValue(user);
  });

  it('sin cabecera x-api-key deja pasar sin tocar nada', async () => {
    const { request, result } = run(
      { authorization: 'Bearer x' },
      Rutas.prototype.cerrada,
    );
    await expect(result).resolves.toBe(true);
    expect(request.user).toBeUndefined();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it.each([
    ['de handler', Rutas.prototype.publica, Rutas],
    ['de clase', Publica.prototype.ruta, Publica],
  ])('en una ruta pública %s ignora la key', async (_, handler, clase) => {
    const { request, result } = run(
      { 'x-api-key': 'mala', authorization: 'Bearer x' },
      handler,
      clase,
    );
    await expect(result).resolves.toBe(true);
    expect(request.user).toBeUndefined();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it.each([
    ['de handler', Rutas.prototype.permitida, Rutas],
    ['de clase', Abierta.prototype.ruta, Abierta],
  ])('autentica y entra con @AllowApiKey %s', async (_, handler, clase) => {
    const { request, result } = run({ 'x-api-key': 'k' }, handler, clase);
    await expect(result).resolves.toBe(true);
    expect(authenticate).toHaveBeenCalledWith('k');
    expect(request.user).toBe(user);
  });

  it('responde 403 en una ruta sin @AllowApiKey', async () => {
    const { result } = run({ 'x-api-key': 'k' }, Rutas.prototype.cerrada);
    await expect(result).rejects.toThrow(
      new ForbiddenException('Esta ruta no admite API keys'),
    );
  });

  it('una cabecera vacía cuenta como presente', async () => {
    authenticate.mockRejectedValue(new UnauthorizedException());
    const { result } = run({ 'x-api-key': '' });
    await expect(result).rejects.toThrow(UnauthorizedException);
    expect(authenticate).toHaveBeenCalledWith('');
  });

  it.each(['Bearer x', ''])(
    'rechaza con 401 la key junto a Authorization "%s"',
    async (authorization) => {
      const { request, result } = run({ 'x-api-key': 'k', authorization });
      await expect(result).rejects.toThrow(UnauthorizedException);
      expect(authenticate).not.toHaveBeenCalled();
      expect(request.user).toBeUndefined();
    },
  );
});
