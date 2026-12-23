import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { RealtimeService } from './realtime.service';
import { UserRole } from '../auth/dto/auth.dto';
import { AuthService } from '../auth/auth.service';
import { EventOwnerService } from '../../common/events/event-owner.service';

describe('RealtimeService', () => {
  let service: RealtimeService;
  let jwtService: { verify: jest.Mock };
  let configService: { get: jest.Mock };
  let resolver: { resolve: jest.Mock };
  let authService: { validatePayload: jest.Mock };

  beforeEach(async () => {
    jwtService = {
      verify: jest.fn((token: string) => {
        if (token === 'valid-token') {
          return {
            sub: 'user-1',
            email: 'test@test.com',
            rol: UserRole.USER,
            tenantId: 'tenant-1',
          };
        }
        throw new Error('Invalid token');
      }),
    };
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'jwt.secret') return 'test-secret';
        return undefined;
      }),
    };

    resolver = { resolve: jest.fn().mockResolvedValue(undefined) };

    authService = {
      validatePayload: jest.fn((payload: object) => Promise.resolve(payload)),
    };

    const module = await Test.createTestingModule({
      providers: [
        RealtimeService,
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
        { provide: EventOwnerService, useValue: resolver },
        { provide: AuthService, useValue: authService },
      ],
    }).compile();

    service = module.get(RealtimeService);
  });

  describe('validateToken', () => {
    it('should return payload for valid token', async () => {
      const result = await service.validateToken('valid-token');
      expect(result).toBeDefined();
      expect(result!.sub).toBe('user-1');
      expect(result!.tenantId).toBe('tenant-1');
    });

    it('should return null for invalid token', async () => {
      const result = await service.validateToken('invalid-token');
      expect(result).toBeNull();
      expect(authService.validatePayload).not.toHaveBeenCalled();
    });

    it('aplica las mismas reglas de acceso que el resto de la API', async () => {
      authService.validatePayload.mockResolvedValueOnce({
        sub: 'user-1',
        tenantId: 'tenant-vigente',
      });
      expect(await service.validateToken('valid-token')).toEqual({
        sub: 'user-1',
        tenantId: 'tenant-vigente',
      });
      // Sin el segundo argumento: un refresh token no abre el stream.
      expect(authService.validatePayload.mock.calls[0]).toEqual([
        expect.objectContaining({ sub: 'user-1' }),
      ]);

      const rejected = new UnauthorizedException(
        'El tenant está suspendido o inactivo',
      );
      authService.validatePayload.mockRejectedValueOnce(rejected);
      await expect(service.validateToken('valid-token')).rejects.toBe(rejected);
    });
  });

  describe('createConnection', () => {
    it('should create a connection and return observable', () => {
      const payload = {
        sub: 'user-1',
        email: 'test@test.com',
        rol: UserRole.USER,
        tenantId: 'tenant-1',
      };
      const observable = service.createConnection('client-1', payload);
      expect(observable).toBeDefined();
    });

    it('should allow multiple connections', () => {
      const payload = {
        sub: 'user-2',
        email: 'test2@test.com',
        rol: UserRole.ADMIN,
        tenantId: 'tenant-2',
      };
      service.createConnection('client-1', {
        sub: 'u1',
        email: 'e',
        rol: UserRole.USER,
        tenantId: 't1',
      });
      service.createConnection('client-2', payload);
    });
  });

  describe('removeConnection', () => {
    it('should remove an existing connection', () => {
      const payload = {
        sub: 'user-1',
        email: 'test@test.com',
        rol: UserRole.USER,
        tenantId: 'tenant-1',
      };
      service.createConnection('client-1', payload);
      service.removeConnection('client-1');
    });

    it('should not throw when removing non-existent connection', () => {
      expect(() => service.removeConnection('non-existent')).not.toThrow();
    });
  });

  describe('cambios de acceso', () => {
    const connect = (sub: string, tenantId: string | null, rol: UserRole) => {
      const closed = jest.fn();
      service
        .createConnection(`${sub}-${Math.random()}`, {
          sub,
          email: '',
          rol,
          tenantId,
        })
        .subscribe({ complete: closed });
      return closed;
    };

    it('cierra solo los streams del tenant suspendido', () => {
      const first = connect('u1', 't1', UserRole.ADMIN);
      const second = connect('u2', 't1', UserRole.USER);
      const other = connect('u3', 't2', UserRole.USER);
      const superadmin = connect('u4', null, UserRole.SUPERADMIN);

      service.handleAccesoCambiado({ tenantId: 't1' });

      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
      expect(other).not.toHaveBeenCalled();
      expect(superadmin).not.toHaveBeenCalled();
    });

    it('cierra todos los streams de un usuario y ninguno más', () => {
      const tabs = [
        connect('u1', null, UserRole.SUPERADMIN),
        connect('u1', null, UserRole.SUPERADMIN),
      ];
      const other = connect('u2', null, UserRole.SUPERADMIN);

      service.handleAccesoCambiado({ usuarioId: 'u1' });

      for (const tab of tabs) expect(tab).toHaveBeenCalledTimes(1);
      expect(other).not.toHaveBeenCalled();
    });
  });

  describe('event handlers', () => {
    it('should broadcast comprobante.autorizado event', () => {
      const payload = {
        sub: 'user-1',
        email: 'test@test.com',
        rol: UserRole.USER,
        tenantId: 'tenant-1',
      };
      service.createConnection('client-1', payload);

      expect(() =>
        service.handleComprobanteAutorizado({
          claveAcceso: '1234567890123456789012345678901234567890123456789',
          estado: 'AUTORIZADO',
          tenantId: 'tenant-1',
        }),
      ).not.toThrow();
    });

    it('should broadcast comprobante.rechazado event', () => {
      expect(() =>
        service.handleComprobanteRechazado({
          claveAcceso: '1234567890123456789012345678901234567890123456789',
          estado: 'RECHAZADO',
          tenantId: 'tenant-1',
        }),
      ).not.toThrow();
    });

    it('should broadcast comprobante.creado event', () => {
      expect(() =>
        service.handleComprobanteCreado({
          claveAcceso: '1234567890123456789012345678901234567890123456789',
          estado: 'PENDIENTE',
          tenantId: 'tenant-1',
        }),
      ).not.toThrow();
    });

    it('should broadcast comprobante.anulado event', () => {
      expect(() =>
        service.handleComprobanteAnulado({
          claveAcceso: '1234567890123456789012345678901234567890123456789',
          tenantId: 'tenant-1',
        }),
      ).not.toThrow();
    });

    it('should broadcast plantilla.creada event', () => {
      expect(() =>
        service.handlePlantillaCreada({ templateId: 'report' }),
      ).not.toThrow();
    });

    it('should broadcast plantilla.eliminada event', () => {
      expect(() =>
        service.handlePlantillaEliminada({ templateId: 'report' }),
      ).not.toThrow();
    });

    it('should broadcast certificado.subido event', () => {
      expect(() =>
        service.handleCertificadoSubido({
          fileName: 'cert.p12',
          tenantId: 'tenant-1',
        }),
      ).not.toThrow();
    });

    it('should broadcast certificado.eliminado event', () => {
      expect(() =>
        service.handleCertificadoEliminado({
          fileName: 'cert.p12',
          tenantId: 'tenant-1',
        }),
      ).not.toThrow();
    });
  });

  describe('broadcast filtering', () => {
    it('should only send events to matching tenant', () => {
      const payload1 = {
        sub: 'u1',
        email: 'e1',
        rol: UserRole.USER,
        tenantId: 'tenant-1',
      };
      const payload2 = {
        sub: 'u2',
        email: 'e2',
        rol: UserRole.USER,
        tenantId: 'tenant-2',
      };

      service.createConnection('client-1', payload1);
      service.createConnection('client-2', payload2);

      expect(() =>
        service.handleComprobanteAutorizado({
          claveAcceso: 'test',
          estado: 'AUTORIZADO',
          tenantId: 'tenant-1',
        }),
      ).not.toThrow();
    });

    it('should send events to all tenants for SUPERADMIN', () => {
      const adminPayload = {
        sub: 'admin',
        email: 'admin@test.com',
        rol: UserRole.SUPERADMIN,
        tenantId: null as any,
      };
      service.createConnection('admin-client', adminPayload);

      expect(() =>
        service.handleComprobanteAutorizado({
          claveAcceso: 'test',
          estado: 'AUTORIZADO',
          tenantId: 'tenant-99',
        }),
      ).not.toThrow();
    });
  });

  describe('aislamiento entre tenants', () => {
    const connect = (rol: UserRole, tenantId: string | null) => {
      const received: unknown[] = [];
      service
        .createConnection(`${rol}-${tenantId}`, {
          sub: 'u',
          email: 'e',
          rol,
          tenantId,
        })
        .subscribe((event) => received.push(event));
      return received;
    };
    let uno: unknown[];
    let dos: unknown[];
    let huerfano: unknown[];
    let admin: unknown[];

    beforeEach(() => {
      uno = connect(UserRole.USER, 'tenant-1');
      dos = connect(UserRole.ADMIN, 'tenant-2');
      huerfano = connect(UserRole.USER, null);
      admin = connect(UserRole.SUPERADMIN, null);
    });

    const payload = {
      claveAcceso: 'c',
      estado: 'E',
      tipoComprobante: '01',
      emisorRuc: 'r',
      error: 'secreto',
    };
    const base = { claveAcceso: 'c', estado: 'E', tipoComprobante: '01' };
    const comprobantes = [
      ['autorizado', 'handleComprobanteAutorizado', base],
      ['rechazado', 'handleComprobanteRechazado', base],
      ['creado', 'handleComprobanteCreado', base],
      ['anulado', 'handleComprobanteAnulado', { claveAcceso: 'c' }],
      [
        'persistencia_fallida',
        'handleComprobantePersistenciaFallida',
        { claveAcceso: 'c', tipoComprobante: '01', emisorRuc: 'r' },
      ],
    ] as const;

    it.each(comprobantes)(
      'comprobante.%s llega solo a su tenant y a SUPERADMIN',
      async (nombre, handler, data) => {
        resolver.resolve.mockResolvedValue({
          emisorId: 'e-1',
          tenantId: 'tenant-1',
        });

        await service[handler](payload);

        const event = { event: `comprobante.${nombre}`, data };
        expect(resolver.resolve).toHaveBeenCalledWith(payload);
        expect(uno).toEqual([event]);
        expect(admin).toEqual([event]);
        expect(dos).toEqual([]);
        expect(huerfano).toEqual([]);
      },
    );

    it.each(comprobantes)(
      'comprobante.%s sin dueño solo llega a SUPERADMIN',
      async (_nombre, handler) => {
        for (const owner of [undefined, { emisorId: 'e', tenantId: null }]) {
          resolver.resolve.mockResolvedValueOnce(owner);
          await service[handler]({ ...payload, tenantId: 'tenant-1' });
        }

        expect(admin).toHaveLength(2);
        expect([...uno, ...dos, ...huerfano]).toEqual([]);
      },
    );

    it('entrega en el orden de emisión aunque una consulta tarde más', async () => {
      const owner = { emisorId: 'e-1', tenantId: 'tenant-1' };
      resolver.resolve
        .mockImplementationOnce(
          () => new Promise((done) => setTimeout(() => done(owner), 20)),
        )
        .mockRejectedValueOnce(new Error('inesperado'))
        .mockResolvedValue(owner);

      await Promise.allSettled([
        service.handleComprobanteCreado(payload),
        service.handleComprobanteRechazado(payload),
        service.handleComprobanteAutorizado(payload),
      ]);

      expect(uno.map(({ event }) => event)).toEqual([
        'comprobante.creado',
        'comprobante.autorizado',
      ]);
    });

    it('una consulta colgada no frena los eventos de otros comprobantes', async () => {
      const owner = { emisorId: 'e-1', tenantId: 'tenant-1' };
      resolver.resolve
        .mockReturnValueOnce(new Promise(() => undefined))
        .mockResolvedValue(owner);

      void service.handleComprobanteCreado(payload);
      await service.handleComprobanteCreado({ ...payload, claveAcceso: 'z' });

      expect(uno).toHaveLength(1);
    });

    it('certificado.eliminado no envía el tenantId usado para enrutar', () => {
      const data = { fileName: 'x', emisoresActualizados: 1 };
      service.handleCertificadoEliminado({ ...data, tenantId: 'tenant-1' });
      expect(uno).toEqual([{ event: 'certificado.eliminado', data }]);
    });

    it.each(['handleCertificadoSubido', 'handleCertificadoEliminado'] as const)(
      '%s usa el tenant del evento y sin él solo llega a SUPERADMIN',
      (handler) => {
        service[handler]({ fileName: 'a', tenantId: 'tenant-2' });
        service[handler]({ fileName: 'b', tenantId: null });
        service[handler]({ fileName: 'c' });

        expect(dos).toHaveLength(1);
        expect(admin).toHaveLength(3);
        expect([...uno, ...huerfano]).toEqual([]);
      },
    );

    it.each(['handlePlantillaCreada', 'handlePlantillaEliminada'] as const)(
      '%s llega a todos',
      (handler) => {
        service[handler]({ id: 'report' });

        for (const received of [uno, dos, huerfano, admin]) {
          expect(received).toHaveLength(1);
        }
      },
    );
  });
});
