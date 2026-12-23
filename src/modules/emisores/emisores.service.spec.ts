import { Test } from '@nestjs/testing';
import {
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { EmisoresService } from './emisores.service';
import { EmisoresRepository } from './emisores.repository';
import { EncryptionService } from '../../common/services/encryption.service';
import {
  CreateEmisorDto,
  UpdateEmisorDto,
  QueryEmisoresDto,
  EmisorEstado,
  EmisorAmbiente,
} from './dto';
import { UserRole, JwtPayload } from '../auth/dto/auth.dto';

jest.mock('node-forge');

describe('EmisoresService', () => {
  let service: EmisoresService;
  let repository: Record<keyof EmisoresRepository, jest.Mock>;
  let encryptionService: jest.Mocked<EncryptionService>;

  const mockEmisorRow = {
    id: 'emisor-uuid-1',
    ruc: '1712345678001',
    razon_social: 'Empresa Test S.A.',
    nombre_comercial: 'Empresa Test',
    direccion_matriz: 'Av. Principal 123',
    obligado_contabilidad: true,
    contribuyente_especial: '12345',
    agente_retencion: 'RET-001',
    contribuyente_rimpe: false,
    ambiente: '1',
    estado: 'ACTIVO',
    tenant_id: 'tenant-uuid-1',
    tiene_certificado: false,
    certificado_valido_hasta: null,
    certificado_sujeto: null,
    created_at: new Date('2026-01-01'),
    updated_at: new Date('2026-01-01'),
  };

  const mockEmisorResponse = {
    id: 'emisor-uuid-1',
    ruc: '1712345678001',
    razonSocial: 'Empresa Test S.A.',
    nombreComercial: 'Empresa Test',
    direccionMatriz: 'Av. Principal 123',
    obligadoContabilidad: true,
    contribuyenteEspecial: '12345',
    agenteRetencion: 'RET-001',
    contribuyenteRimpe: false,
    ambiente: '1',
    estado: 'ACTIVO',
    tenantId: 'tenant-uuid-1',
    tieneCertificado: false,
    certificadoValidoHasta: undefined,
    certificadoSujeto: undefined,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const superadminUser: JwtPayload = {
    sub: 'user-uuid-1',
    email: 'admin@test.com',
    rol: UserRole.SUPERADMIN,
    tenantId: null,
  };

  const tenantUser: JwtPayload = {
    sub: 'user-uuid-2',
    email: 'user@test.com',
    rol: UserRole.ADMIN,
    tenantId: 'tenant-uuid-1',
  };

  const otherTenantUser: JwtPayload = {
    sub: 'user-uuid-3',
    email: 'other@test.com',
    rol: UserRole.ADMIN,
    tenantId: 'tenant-uuid-2',
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        EmisoresService,
        {
          provide: EmisoresRepository,
          useValue: {
            findPage: jest.fn(),
            findPageByTenant: jest.fn(),
            findActivosByTenant: jest.fn(),
            findById: jest.fn(),
            findByRuc: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            asignarTenant: jest.fn(),
            saveCertificado: jest.fn(),
            clearCertificado: jest.fn(),
          },
        },
        {
          provide: EncryptionService,
          useValue: {
            encrypt: jest.fn(),
            decrypt: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(EmisoresService);
    repository = module.get(EmisoresRepository);
    encryptionService = module.get(EncryptionService);

    jest.clearAllMocks();
  });

  // ─── findAll ────────────────────────────────────────────────────────────

  describe('findAll', () => {
    const query: QueryEmisoresDto = { limit: 20 };

    it('debe retornar emisores paginados con cursor y hasMore', async () => {
      const rows = [mockEmisorRow];
      repository.findPage.mockResolvedValueOnce(rows);

      const result = await service.findAll(query);

      expect(result.data).toHaveLength(1);
      expect(result.hasMore).toBe(false);
      expect(result.nextCursor).toBeNull();
      expect(result.data[0].ruc).toBe('1712345678001');
    });

    it('debe calcular hasMore y nextCursor cuando hay más resultados', async () => {
      const rows = Array.from({ length: 21 }, (_, i) => ({
        ...mockEmisorRow,
        id: `emisor-uuid-${i + 1}`,
      }));
      repository.findPage.mockResolvedValueOnce(rows);

      const result = await service.findAll({ limit: 20 });

      expect(result.hasMore).toBe(true);
      expect(result.nextCursor).toBe('emisor-uuid-20');
      expect(result.data).toHaveLength(20);
    });

    it('debe filtrar por estado cuando se proporciona', async () => {
      repository.findPage.mockResolvedValueOnce([]);

      await service.findAll({ estado: EmisorEstado.INACTIVO });

      expect(repository.findPage).toHaveBeenCalledWith(
        expect.objectContaining({ estado: 'INACTIVO' }),
      );
    });

    it('debe filtrar por tenantId cuando se proporciona', async () => {
      repository.findPage.mockResolvedValueOnce([]);

      await service.findAll({ tenantId: 'tenant-uuid-1' });

      expect(repository.findPage).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: 'tenant-uuid-1' }),
      );
    });

    it('debe filtrar por cursor cuando se proporciona', async () => {
      repository.findPage.mockResolvedValueOnce([]);

      await service.findAll({ cursor: 'some-cursor-uuid' });

      expect(repository.findPage).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: 'some-cursor-uuid' }),
      );
    });

    it('debe usar limit por defecto 20 si no se especifica', async () => {
      repository.findPage.mockResolvedValueOnce([]);

      await service.findAll({});

      expect(repository.findPage).toHaveBeenCalledWith({
        estado: 'ACTIVO',
        tenantId: undefined,
        cursor: undefined,
        limit: 21,
      });
    });
  });

  // ─── findAllByTenant ────────────────────────────────────────────────────

  describe('findAllByTenant', () => {
    it('debe filtrar emisores por tenant_id', async () => {
      repository.findPageByTenant.mockResolvedValueOnce([mockEmisorRow]);

      const result = await service.findAllByTenant('tenant-uuid-1', {
        limit: 20,
      });

      expect(result.data).toHaveLength(1);
      expect(repository.findPageByTenant).toHaveBeenCalledWith(
        'tenant-uuid-1',
        {
          estado: 'ACTIVO',
          cursor: undefined,
          limit: 21,
        },
      );
      expect(repository.findPage).not.toHaveBeenCalled();
    });

    it('debe aplicar cursor y estado correctamente', async () => {
      repository.findPageByTenant.mockResolvedValueOnce([]);

      await service.findAllByTenant('tenant-uuid-1', {
        cursor: 'cursor-uuid',
        estado: EmisorEstado.INACTIVO,
      });

      expect(repository.findPageByTenant).toHaveBeenCalledWith(
        'tenant-uuid-1',
        {
          estado: 'INACTIVO',
          cursor: 'cursor-uuid',
          limit: 21,
        },
      );
    });
  });

  // ─── findOne ────────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('debe retornar el emisor cuando existe', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.findOne('emisor-uuid-1');

      expect(result.id).toBe('emisor-uuid-1');
    });

    it('debe lanzar NotFoundException cuando no existe', async () => {
      repository.findById.mockResolvedValueOnce(undefined);

      await expect(service.findOne('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── findOneSecured ─────────────────────────────────────────────────────

  describe('findOneSecured', () => {
    it('debe retornar el emisor si es SUPERADMIN', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.findOneSecured(
        'emisor-uuid-1',
        superadminUser,
      );

      expect(result.id).toBe('emisor-uuid-1');
    });

    it('debe retornar el emisor si pertenece al tenant del usuario', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.findOneSecured('emisor-uuid-1', tenantUser);

      expect(result.id).toBe('emisor-uuid-1');
    });

    it('debe lanzar ForbiddenException si pertenece a otro tenant', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      await expect(
        service.findOneSecured('emisor-uuid-1', otherTenantUser),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debe lanzar ForbiddenException si el emisor no tiene tenant y el usuario no es SUPERADMIN', async () => {
      const noTenantRow = { ...mockEmisorRow, tenant_id: null };
      repository.findById.mockResolvedValueOnce(noTenantRow);

      await expect(
        service.findOneSecured('emisor-uuid-1', tenantUser),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ─── validateEmisorAccess ───────────────────────────────────────────────

  describe('validateEmisorAccess', () => {
    it('debe retornar el emisor si es SUPERADMIN', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.validateEmisorAccess(
        'emisor-uuid-1',
        superadminUser,
      );

      expect(result.id).toBe('emisor-uuid-1');
    });

    it('debe retornar el emisor si pertenece al tenant del usuario', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.validateEmisorAccess(
        'emisor-uuid-1',
        tenantUser,
      );

      expect(result.id).toBe('emisor-uuid-1');
    });

    it('debe lanzar ForbiddenException si pertenece a otro tenant', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      await expect(
        service.validateEmisorAccess('emisor-uuid-1', otherTenantUser),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debe lanzar ForbiddenException si el usuario no tiene tenantId', async () => {
      const userNoTenant: JwtPayload = {
        sub: 'user-uuid-4',
        email: 'notenant@test.com',
        rol: UserRole.USER,
        tenantId: undefined as any,
      };
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      await expect(
        service.validateEmisorAccess('emisor-uuid-1', userNoTenant),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debe lanzar NotFoundException si el emisor no existe', async () => {
      repository.findById.mockResolvedValueOnce(undefined);

      await expect(
        service.validateEmisorAccess('non-existent', superadminUser),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── validateRucAccess ──────────────────────────────────────────────────

  describe('validateRucAccess', () => {
    it('debe retornar el emisor si es SUPERADMIN', async () => {
      repository.findByRuc.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.validateRucAccess(
        '1712345678001',
        superadminUser,
      );

      expect(result.ruc).toBe('1712345678001');
    });

    it('debe retornar el emisor si el RUC pertenece al tenant del usuario', async () => {
      repository.findByRuc.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.validateRucAccess(
        '1712345678001',
        tenantUser,
      );

      expect(result.ruc).toBe('1712345678001');
    });

    it('debe lanzar ForbiddenException si el RUC pertenece a otro tenant', async () => {
      repository.findByRuc.mockResolvedValueOnce(mockEmisorRow);

      await expect(
        service.validateRucAccess('1712345678001', otherTenantUser),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debe lanzar NotFoundException si el RUC no existe', async () => {
      repository.findByRuc.mockResolvedValueOnce(undefined);

      await expect(
        service.validateRucAccess('9999999999999', superadminUser),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── matriz de acceso ──────────────────────────────────────────────────

  describe.each(['validateEmisorAccess', 'validateRucAccess'] as const)(
    'matriz de %s',
    (metodo) => {
      const usuario = (rol: UserRole, tenantId: string | null): JwtPayload => ({
        sub: 'u',
        email: 'u@test.com',
        rol,
        tenantId,
      });
      const sembrar = (row: unknown) => {
        repository.findById.mockResolvedValueOnce(row);
        repository.findByRuc.mockResolvedValueOnce(row);
      };

      it.each([
        ['tenant-uuid-1', UserRole.ADMIN, 'tenant-uuid-1', true],
        ['tenant-uuid-1', UserRole.USER, 'tenant-uuid-1', true],
        ['tenant-uuid-1', UserRole.ADMIN, 'tenant-uuid-2', false],
        ['tenant-uuid-1', UserRole.ADMIN, null, false],
        [null, UserRole.ADMIN, 'tenant-uuid-1', false],
        [null, UserRole.USER, 'tenant-uuid-1', false],
        [null, UserRole.ADMIN, null, false],
        [undefined, UserRole.ADMIN, undefined, false],
        ['tenant-uuid-1', UserRole.SUPERADMIN, null, true],
        [null, UserRole.SUPERADMIN, null, true],
      ])(
        'emisor de %s, %s del tenant %s: acceso %s',
        async (delEmisor, rol, delUsuario, permitido) => {
          sembrar({ ...mockEmisorRow, tenant_id: delEmisor });
          const result = service[metodo](
            'x',
            usuario(rol, delUsuario as string | null),
          );

          if (permitido) {
            await expect(result).resolves.toMatchObject({
              id: 'emisor-uuid-1',
            });
          } else {
            await expect(result).rejects.toMatchObject({
              status: 403,
              message: 'No tienes acceso a este emisor',
            });
          }
        },
      );

      it('un emisor inexistente responde 404', async () => {
        sembrar(undefined);
        await expect(service[metodo]('x', tenantUser)).rejects.toThrow(
          NotFoundException,
        );
      });
    },
  );

  // ─── findByRuc ──────────────────────────────────────────────────────────

  describe('findByRuc', () => {
    it('debe retornar el emisor cuando existe', async () => {
      repository.findByRuc.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.findByRuc('1712345678001');

      expect(result).not.toBeNull();
      expect(result!.ruc).toBe('1712345678001');
    });

    it('debe retornar null cuando no existe', async () => {
      repository.findByRuc.mockResolvedValueOnce(undefined);

      const result = await service.findByRuc('9999999999999');

      expect(result).toBeNull();
    });
  });

  // ─── findByTenantId ─────────────────────────────────────────────────────

  describe('findByTenantId', () => {
    it('debe retornar emisores activos del tenant', async () => {
      repository.findActivosByTenant.mockResolvedValueOnce([mockEmisorRow]);

      const result = await service.findByTenantId('tenant-uuid-1');

      expect(result).toHaveLength(1);
      expect(result[0].estado).toBe('ACTIVO');
      expect(repository.findActivosByTenant).toHaveBeenCalledWith(
        'tenant-uuid-1',
      );
    });

    it('debe retornar array vacío si el tenant no tiene emisores', async () => {
      repository.findActivosByTenant.mockResolvedValueOnce([]);

      const result = await service.findByTenantId('empty-tenant');

      expect(result).toEqual([]);
    });
  });

  // ─── create ─────────────────────────────────────────────────────────────

  describe('create', () => {
    const createDto: CreateEmisorDto = {
      ruc: '1712345678001',
      razonSocial: 'Empresa Test S.A.',
      direccionMatriz: 'Av. Principal 123',
      ambiente: EmisorAmbiente.PRUEBAS,
    };

    it('debe crear un emisor exitosamente', async () => {
      repository.findByRuc.mockResolvedValueOnce(undefined);
      repository.create.mockResolvedValueOnce({ id: 'emisor-uuid-1' });
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      const result = await service.create(createDto);

      expect(result.id).toBe('emisor-uuid-1');
      expect(repository.create).toHaveBeenCalledTimes(1);
      expect(repository.findById).toHaveBeenCalledWith('emisor-uuid-1');
    });

    it('debe lanzar BadRequestException si el RUC ya existe', async () => {
      repository.findByRuc.mockResolvedValueOnce(mockEmisorRow); // findByRuc → existe

      await expect(service.create(createDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('responde el mismo 400 si el RUC se crea entre la comprobación y el insert', async () => {
      repository.create.mockRejectedValueOnce(
        Object.assign(new Error('duplicate key'), {
          code: '23505',
          constraint: 'emisores_ruc_key',
        }),
      );

      await expect(service.create(createDto)).rejects.toMatchObject({
        status: 400,
        message: 'Ya existe un emisor con RUC 1712345678001',
      });
    });

    it.each([
      { code: '23505', constraint: 'emisores_pkey' },
      { code: '23503', constraint: 'emisores_ruc_key' },
    ])('deja pasar sin cambios el error %o', async (datos) => {
      const error = Object.assign(new Error('otro'), datos);
      repository.create.mockRejectedValueOnce(error);

      await expect(service.create(createDto)).rejects.toBe(error);
    });

    it('debe lanzar BadRequestException si no se especifica ambiente', async () => {
      const noAmbienteDto = { ...createDto, ambiente: undefined } as any;

      repository.findByRuc.mockResolvedValueOnce(undefined); // findByRuc → no existe

      await expect(service.create(noAmbienteDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar BadRequestException si el ambiente es inválido', async () => {
      const invalidAmbienteDto = { ...createDto, ambiente: 'invalid' as any };

      repository.findByRuc.mockResolvedValueOnce(undefined); // findByRuc → no existe

      await expect(service.create(invalidAmbienteDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe aceptar ambiente como código SRI "1"', async () => {
      const codigoDto = { ...createDto, ambiente: '1' as any };

      repository.findByRuc.mockResolvedValueOnce(undefined);
      repository.create.mockResolvedValueOnce({ id: 'emisor-uuid-1' });
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      await service.create(codigoDto);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ ambiente: '1' }),
      );
    });

    it('debe aceptar ambiente como código SRI "2" (produccion)', async () => {
      const codigoDto = { ...createDto, ambiente: '2' as any };

      repository.findByRuc.mockResolvedValueOnce(undefined);
      repository.create.mockResolvedValueOnce({ id: 'emisor-uuid-1' });
      repository.findById.mockResolvedValueOnce(mockEmisorRow);

      await service.create(codigoDto);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ ambiente: '2' }),
      );
    });
  });

  // ─── update ─────────────────────────────────────────────────────────────

  describe('update', () => {
    it('debe actualizar campos proporcionados', async () => {
      const updateDto: UpdateEmisorDto = {
        razonSocial: 'Empresa Updated S.A.',
        ambiente: EmisorAmbiente.PRODUCCION,
      };

      repository.findById
        .mockResolvedValueOnce(mockEmisorRow)
        .mockResolvedValueOnce(mockEmisorRow);

      const result = await service.update('emisor-uuid-1', updateDto);

      expect(result.id).toBe('emisor-uuid-1');
      expect(repository.update).toHaveBeenCalledWith(
        'emisor-uuid-1',
        expect.objectContaining({
          razon_social: 'Empresa Updated S.A.',
          ambiente: '2',
          nombre_comercial: undefined,
          estado: undefined,
        }),
      );
    });

    it('debe actualizar estado con normalización a mayúsculas', async () => {
      const updateDto: UpdateEmisorDto = {
        estado: EmisorEstado.INACTIVO,
      };

      repository.findById
        .mockResolvedValueOnce(mockEmisorRow)
        .mockResolvedValueOnce(mockEmisorRow);

      await service.update('emisor-uuid-1', updateDto);

      expect(repository.update).toHaveBeenCalledWith(
        'emisor-uuid-1',
        expect.objectContaining({ estado: 'INACTIVO' }),
      );
    });

    it('debe retornar el emisor sin actualizar si no hay campos', async () => {
      const updateDto: UpdateEmisorDto = {};

      repository.findById
        .mockResolvedValueOnce(mockEmisorRow)
        .mockResolvedValueOnce(mockEmisorRow);

      const result = await service.update('emisor-uuid-1', updateDto);

      expect(result.id).toBe('emisor-uuid-1');
      expect(repository.findById).toHaveBeenCalledTimes(2);
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('debe lanzar NotFoundException si el emisor no existe', async () => {
      repository.findById.mockResolvedValueOnce(undefined); // findOne → no existe

      await expect(
        service.update('non-existent', { razonSocial: 'Test' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('debe lanzar BadRequestException si el ambiente es inválido', async () => {
      repository.findById.mockResolvedValueOnce(mockEmisorRow); // findOne

      await expect(
        service.update('emisor-uuid-1', { ambiente: 'invalid' as any }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ─── delete ─────────────────────────────────────────────────────────────

  describe('delete', () => {
    it('debe inactivar un emisor activo', async () => {
      repository.findById
        .mockResolvedValueOnce(mockEmisorRow)
        .mockResolvedValueOnce(mockEmisorRow);

      const result = await service.delete('emisor-uuid-1');

      expect(result.id).toBe('emisor-uuid-1');
      expect(repository.update).toHaveBeenCalledWith('emisor-uuid-1', {
        estado: 'INACTIVO',
      });
    });

    it('debe lanzar BadRequestException si ya está inactivo', async () => {
      const inactivoRow = { ...mockEmisorRow, estado: 'INACTIVO' };
      repository.findById.mockResolvedValueOnce(inactivoRow); // findOne

      await expect(service.delete('emisor-uuid-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar NotFoundException si no existe', async () => {
      repository.findById.mockResolvedValueOnce(undefined);

      await expect(service.delete('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── uploadCertificado ──────────────────────────────────────────────────

  describe('uploadCertificado', () => {
    it('debe guardar el certificado en BD con password encriptado', async () => {
      const mockCertInfo = {
        validoHasta: new Date('2027-01-01'),
        sujeto: 'CN=Test Cert',
      };

      // Spy on the private method via prototype
      jest
        .spyOn(service as any, 'extractCertificateInfo')
        .mockReturnValueOnce(mockCertInfo);

      encryptionService.encrypt.mockResolvedValueOnce('encrypted-password');

      repository.findById
        .mockResolvedValueOnce(mockEmisorRow)
        .mockResolvedValueOnce(mockEmisorRow);

      const result = await service.uploadCertificado(
        'emisor-uuid-1',
        Buffer.from('fake-p12'),
        'password123',
      );

      expect(result.id).toBe('emisor-uuid-1');
      expect(encryptionService.encrypt).toHaveBeenCalledWith('password123');
      expect(repository.saveCertificado).toHaveBeenCalledWith('emisor-uuid-1', {
        certificado_p12: Buffer.from('fake-p12'),
        certificado_password_encrypted: 'encrypted-password',
        certificado_valido_hasta: mockCertInfo.validoHasta,
        certificado_sujeto: 'CN=Test Cert',
      });
    });

    it('debe lanzar BadRequestException si el certificado es inválido', async () => {
      jest
        .spyOn(service as any, 'extractCertificateInfo')
        .mockImplementationOnce(() => {
          throw new Error('Certificado inválido');
        });

      repository.findById.mockResolvedValueOnce(mockEmisorRow); // findOne

      await expect(
        service.uploadCertificado('emisor-uuid-1', Buffer.from('bad'), 'pass'),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe lanzar NotFoundException si el emisor no existe', async () => {
      repository.findById.mockResolvedValueOnce(undefined);

      await expect(
        service.uploadCertificado('non-existent', Buffer.from('p12'), 'pass'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── deleteCertificado ──────────────────────────────────────────────────

  describe('deleteCertificado', () => {
    it('debe eliminar el certificado del emisor', async () => {
      repository.findById
        .mockResolvedValueOnce(mockEmisorRow)
        .mockResolvedValueOnce(mockEmisorRow);

      const result = await service.deleteCertificado('emisor-uuid-1');

      expect(result.id).toBe('emisor-uuid-1');
      expect(repository.clearCertificado).toHaveBeenCalledWith('emisor-uuid-1');
    });

    it('debe lanzar NotFoundException si el emisor no existe', async () => {
      repository.findById.mockResolvedValueOnce(undefined);

      await expect(service.deleteCertificado('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── mapToResponse (implicit via all methods) ───────────────────────────

  describe('mapToResponse (cobertura indirecta)', () => {
    it('debe mapear correctamente row a EmisorResponseDto', async () => {
      const rowWithCert = {
        ...mockEmisorRow,
        tiene_certificado: true,
        certificado_valido_hasta: new Date('2027-01-01'),
        certificado_sujeto: 'CN=Test',
      };
      repository.findById.mockResolvedValueOnce(rowWithCert);

      const result = await service.findOne('emisor-uuid-1');

      expect(result.tieneCertificado).toBe(true);
      expect(result.certificadoSujeto).toBe('CN=Test');
      expect(result.certificadoValidoHasta).toBe('2027-01-01T00:00:00.000Z');
    });
  });
});
