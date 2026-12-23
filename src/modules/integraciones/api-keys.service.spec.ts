import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { Ambiente } from '../sri/constants';
import type { ApiKeysRepository } from './api-keys.repository';
import { ApiKeysService } from './api-keys.service';

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');
const KEY = `sk_live_${'a'.repeat(43)}`;

describe('ApiKeysService', () => {
  const admin: JwtPayload = {
    sub: 'user-1',
    email: 'admin@test.com',
    rol: UserRole.ADMIN,
    tenantId: 'tenant-1',
  };
  const fila = {
    id: 'key-1',
    nombre: 'ERP',
    ambiente: Ambiente.PRODUCCION,
    key_hint: 'sk_live_…aaaa',
    expira_at: null,
    ultimo_uso_at: null,
    revocada_at: null,
    created_at: new Date('2026-01-01'),
  };
  const respuesta = {
    id: 'key-1',
    nombre: 'ERP',
    ambiente: '2',
    keyHint: 'sk_live_…aaaa',
    expiraAt: null,
    ultimoUsoAt: null,
    revocadaAt: null,
    createdAt: fila.created_at,
  };
  const repository = {
    isActiveAdmin: jest.fn(),
    create: jest.fn(),
    findByTenant: jest.fn(),
    revoke: jest.fn(),
    findActiveByHash: jest.fn(),
    touch: jest.fn(),
  };
  let service: ApiKeysService;

  beforeEach(() => {
    jest.resetAllMocks();
    repository.isActiveAdmin.mockResolvedValue(true);
    repository.create.mockResolvedValue(fila);
    repository.findByTenant.mockResolvedValue([fila]);
    repository.revoke.mockResolvedValue(fila);
    repository.touch.mockResolvedValue(undefined);
    service = new ApiKeysService(repository as unknown as ApiKeysRepository);
  });

  it.each([
    [Ambiente.PRUEBAS, 'sk_test_'],
    [Ambiente.PRODUCCION, 'sk_live_'],
  ])(
    'ambiente %s genera %s y guarda solo el hash',
    async (ambiente, prefijo) => {
      const { apiKey, ...resto } = await service.create(
        { nombre: 'ERP', ambiente },
        admin,
      );

      expect(apiKey).toMatch(new RegExp(`^${prefijo}[A-Za-z0-9_-]{43}$`));
      expect(resto).toEqual(respuesta);
      expect(repository.isActiveAdmin).toHaveBeenCalledWith(
        'user-1',
        'tenant-1',
      );
      expect(repository.create).toHaveBeenCalledWith({
        tenant_id: 'tenant-1',
        nombre: 'ERP',
        ambiente,
        key_hash: sha256(apiKey),
        key_hint: `${prefijo}…${apiKey.slice(-4)}`,
        creado_por: 'user-1',
        expira_at: null,
      });
    },
  );

  it('cada key es distinta', async () => {
    const dto = { nombre: 'ERP', ambiente: Ambiente.PRUEBAS };
    const a = await service.create(dto, admin);
    const b = await service.create(dto, admin);
    expect(a.apiKey).not.toBe(b.apiKey);
  });

  it('exige un vencimiento futuro', async () => {
    const crear = (expiraAt: string) =>
      service.create(
        { nombre: 'ERP', ambiente: Ambiente.PRUEBAS, expiraAt },
        admin,
      );
    await expect(crear('2020-01-01T00:00:00Z')).rejects.toThrow(
      new BadRequestException('expiraAt debe ser una fecha futura'),
    );
    expect(repository.create).not.toHaveBeenCalled();

    await crear('2999-01-01T00:00:00Z');
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ expira_at: new Date('2999-01-01T00:00:00Z') }),
    );
  });

  it('no crea si el usuario ya no es ADMIN activo o no tiene tenant', async () => {
    const dto = { nombre: 'ERP', ambiente: Ambiente.PRUEBAS };
    await expect(
      service.create(dto, { ...admin, tenantId: null }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    repository.isActiveAdmin.mockResolvedValue(false);
    await expect(service.create(dto, admin)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('lista y revoca dentro del tenant, sin hash ni secreto', async () => {
    expect(await service.findAll(admin)).toEqual([respuesta]);
    expect(repository.findByTenant).toHaveBeenCalledWith('tenant-1');
    expect(await service.revoke('key-1', admin)).toEqual(respuesta);
    expect(repository.revoke).toHaveBeenCalledWith('key-1', 'tenant-1');
  });

  it('lista y revoca exigen un ADMIN activo de un tenant activo', async () => {
    repository.isActiveAdmin.mockResolvedValue(false);
    await expect(service.findAll(admin)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.revoke('key-1', admin)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(repository.findByTenant).not.toHaveBeenCalled();
    expect(repository.revoke).not.toHaveBeenCalled();
  });

  it('revocar una key ajena, inexistente o ya revocada responde 404', async () => {
    repository.revoke.mockResolvedValue(undefined);
    await expect(service.revoke('key-9', admin)).rejects.toThrow(
      new NotFoundException('API key con ID key-9 no encontrada o ya revocada'),
    );
  });

  it('autentica como el tenant de la key, con rol USER', async () => {
    repository.findActiveByHash.mockResolvedValue({
      id: 'key-1',
      tenant_id: 'tenant-1',
      ambiente: Ambiente.PRODUCCION,
    });
    expect(await service.authenticate(KEY)).toEqual({
      sub: 'key-1',
      email: '',
      rol: UserRole.USER,
      tenantId: 'tenant-1',
      apiKey: { id: 'key-1', ambiente: '2' },
    });
    expect(repository.findActiveByHash).toHaveBeenCalledWith(sha256(KEY));
    expect(repository.touch).toHaveBeenCalledWith('key-1');
  });

  it('un fallo al registrar el uso no impide autenticar', async () => {
    repository.findActiveByHash.mockResolvedValue({
      id: 'key-1',
      tenant_id: 'tenant-1',
      ambiente: Ambiente.PRODUCCION,
    });
    repository.touch.mockRejectedValue(new Error('sin conexión'));
    await expect(service.authenticate(KEY)).resolves.toBeDefined();
  });

  it.each(['', 'abc', `sk_prod_${'a'.repeat(43)}`, `${KEY}a`, `${KEY}\n`])(
    'rechaza %j sin consultar la base',
    async (key) => {
      await expect(service.authenticate(key)).rejects.toThrow(
        new UnauthorizedException('API key inválida'),
      );
      expect(repository.findActiveByHash).not.toHaveBeenCalled();
    },
  );

  it('rechaza con el mismo mensaje una key bien formada que no está vigente', async () => {
    repository.findActiveByHash.mockResolvedValue(undefined);
    await expect(service.authenticate(KEY)).rejects.toThrow(
      new UnauthorizedException('API key inválida'),
    );
    expect(repository.touch).not.toHaveBeenCalled();
  });
});
