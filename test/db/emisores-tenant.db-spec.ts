import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createCache } from 'cache-manager';
import request from 'supertest';
import type { App } from 'supertest/types';
import { EmisionCacheService } from '../../src/common/cache/emision-cache.service';
import { EncryptionService } from '../../src/common/services/encryption.service';
import { DatabaseService } from '../../src/database';
import type { EmisoresSelect } from '../../src/database/schema';
import { UserRole, type JwtPayload } from '../../src/modules/auth/dto/auth.dto';
import { EmisorAmbiente } from '../../src/modules/emisores/dto';
import { EmisoresController } from '../../src/modules/emisores/emisores.controller';
import { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import { EmisoresService } from '../../src/modules/emisores/emisores.service';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1);
const B = id(2);
const INACTIVO = id(3);
const INEXISTENTE = id(999);
const SIN_TENANT = id(11);
const DE_A = id(12);

const user = (tenantId: string | null, rol = UserRole.ADMIN): JwtPayload => ({
  sub: 'u',
  email: 'u@test.com',
  rol,
  tenantId,
});
const USERS: Record<string, JwtPayload> = {
  a: user(A),
  none: user(null),
  root: user(null, UserRole.SUPERADMIN),
};

describe('RUC único y asignación de tenant', () => {
  let db: TestDatabase;
  let app: INestApplication;
  let service: EmisoresService;
  let repository: EmisoresRepository;
  let olvidar: jest.SpyInstance;

  const filas = async () =>
    (await db.query<EmisoresSelect>('SELECT * FROM emisores ORDER BY id')).rows;
  const fila = async (emisorId: string) =>
    (await filas()).find((f) => f.id === emisorId)!;
  const put = (who: string, emisorId: string, body: object) =>
    request(app.getHttpServer() as App)
      .put(`/emisores/${emisorId}`)
      .set('x-user', who)
      .send(body);
  const mensaje = (res: request.Response) =>
    (res.body as { message: string }).message;

  /** Retiene las dos primeras lecturas hasta que ambas terminan. */
  const juntar = (method: 'findById' | 'findByRuc') => {
    const real = repository[method].bind(
      repository,
    ) as EmisoresRepository['findById'];
    let llegadas = 0;
    let abrir: () => void;
    const ambas = new Promise<void>((resolve) => (abrir = resolve));
    jest.spyOn(repository, method).mockImplementation(async (value) => {
      const turno = ++llegadas;
      const row = await real(value);
      if (turno === 2) abrir();
      if (turno <= 2) await ambas;
      return row;
    });
  };

  beforeAll(async () => {
    db = await connectTestDatabase();
    const cache = new EmisionCacheService(createCache());
    olvidar = jest.spyOn(cache, 'olvidarEmisores');
    const module = await Test.createTestingModule({
      controllers: [EmisoresController],
      providers: [
        EmisoresService,
        EmisoresRepository,
        { provide: DatabaseService, useValue: db },
        { provide: EmisionCacheService, useValue: cache },
        { provide: EncryptionService, useValue: {} },
      ],
    }).compile();
    service = module.get(EmisoresService);
    repository = module.get(EmisoresRepository);

    app = module.createNestApplication({ logger: false });
    app.use(
      (
        req: { headers: Record<string, string>; user?: JwtPayload },
        _res: unknown,
        next: () => void,
      ) => {
        req.user = USERS[req.headers['x-user']];
        next();
      },
    );
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    // Cierra también el pool
    await app.close();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants, emisores CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre, estado) VALUES
        ('${A}', 'A', 'ACTIVO'), ('${B}', 'B', 'ACTIVO'),
        ('${INACTIVO}', 'C', 'INACTIVO')`,
    );
    await db.query(
      `INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz) VALUES
        ('${SIN_TENANT}', NULL, '1000000000001', 'Libre', 'Quito'),
        ('${DE_A}', '${A}', '2000000000001', 'De A', 'Quito')`,
    );
    olvidar.mockClear();
  });

  afterEach(() => jest.restoreAllMocks());

  it('SUPERADMIN asigna el tenant junto con otros campos', async () => {
    const res = await put('root', SIN_TENANT, {
      tenantId: B,
      razonSocial: 'Asignado',
    }).expect(200);

    expect(res.body).toMatchObject({ tenantId: B, razonSocial: 'Asignado' });
    expect(await fila(SIN_TENANT)).toMatchObject({
      tenant_id: B,
      razon_social: 'Asignado',
    });
    expect(olvidar).toHaveBeenCalledWith(['1000000000001']);
  });

  it('repetir el mismo tenant no falla y aplica los demás campos', async () => {
    await db.query(`UPDATE tenants SET estado = 'INACTIVO' WHERE id = $1`, [A]);
    await put('root', DE_A, { tenantId: A, razonSocial: 'Nuevo' }).expect(200);
    await put('root', DE_A, { tenantId: A }).expect(200);

    expect(await fila(DE_A)).toMatchObject({
      tenant_id: A,
      razon_social: 'Nuevo',
    });
  });

  it('no cambia de tenant ni aplica nada del resto', async () => {
    const antes = await filas();
    const res = await put('root', DE_A, {
      tenantId: B,
      razonSocial: 'No',
    }).expect(400);

    expect(mensaje(res)).toBe('El emisor ya pertenece a otro tenant');
    expect(await filas()).toEqual(antes);
    expect(olvidar).not.toHaveBeenCalled();
  });

  it.each([INACTIVO, INEXISTENTE])(
    'el tenant %s responde 404 y no cambia nada',
    async (tenantId) => {
      const antes = await filas();
      const res = await put('root', SIN_TENANT, {
        tenantId,
        razonSocial: 'No',
      }).expect(404);

      expect(mensaje(res)).toBe(
        `Tenant con ID ${tenantId} no encontrado o inactivo`,
      );
      expect(await filas()).toEqual(antes);
    },
  );

  it.each([
    ['a', DE_A],
    ['a', SIN_TENANT],
    ['none', SIN_TENANT],
  ])('usuario %s recibe 403 y no cambia nada en %s', async (who, emisorId) => {
    const antes = await filas();
    await put(who, emisorId, { tenantId: A, razonSocial: 'No' }).expect(403);
    expect(await filas()).toEqual(antes);
  });

  it('un tenantId que no es UUID responde 400', async () => {
    const antes = await filas();
    for (const tenantId of ['', 'abc', 5]) {
      await put('root', SIN_TENANT, { tenantId }).expect(400);
    }
    expect(await filas()).toEqual(antes);
  });

  it('tenantId null no desasigna: se ignora', async () => {
    await put('root', DE_A, { tenantId: null }).expect(200);
    await put('a', DE_A, { tenantId: null, razonSocial: 'Propio' }).expect(200);

    expect(await fila(DE_A)).toMatchObject({
      tenant_id: A,
      razon_social: 'Propio',
    });
  });

  it('de dos asignaciones simultáneas gana una y la otra no aplica nada', async () => {
    // Dos tenants sin emisor: el perdedor cae por el emisor, no por el tenant
    const D = id(4);
    await db.query(
      `INSERT INTO tenants (id, nombre, estado) VALUES ('${D}', 'D', 'ACTIVO')`,
    );
    juntar('findById');
    const resultados = await Promise.allSettled(
      [B, D].map((tenantId) =>
        service.update(SIN_TENANT, { tenantId, razonSocial: tenantId }),
      ),
    );

    const ganadores = resultados.flatMap((r) =>
      r.status === 'fulfilled' ? [r.value.tenantId] : [],
    );
    expect(ganadores).toHaveLength(1);
    expect(
      resultados.find((r) => r.status === 'rejected')!.reason,
    ).toMatchObject({
      status: 400,
      message: 'El emisor ya pertenece a otro tenant',
    });
    expect(await fila(SIN_TENANT)).toMatchObject({
      tenant_id: ganadores[0],
      razon_social: ganadores[0],
    });
  });

  it.each([
    ['tenants distintos', B, INACTIVO],
    ['el mismo tenant', B, B],
    ['sin tenant', undefined, undefined],
  ])(
    'dos altas simultáneas del mismo RUC (%s): una gana, la otra recibe 400',
    async (_caso, primero, segundo) => {
      const ruc = '3000000000001';
      juntar('findByRuc');
      const resultados = await Promise.allSettled(
        [primero, segundo].map((tenantId) =>
          service.create({
            ruc,
            razonSocial: 'Nuevo',
            direccionMatriz: 'Quito',
            ambiente: EmisorAmbiente.PRUEBAS,
            tenantId,
          }),
        ),
      );

      expect(resultados.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(
        resultados.find((r) => r.status === 'rejected')!.reason,
      ).toMatchObject({
        status: 400,
        message: `Ya existe un emisor con RUC ${ruc}`,
      });
      expect((await filas()).filter((f) => f.ruc === ruc)).toHaveLength(1);
    },
  );

  it('el mismo tenant en mayúsculas no cuenta como otro tenant', async () => {
    const tenantId = 'aaaaaaaa-0000-4000-8000-00000000000a';
    await db.query(
      `INSERT INTO tenants (id, nombre, estado) VALUES ($1, 'U', 'ACTIVO')`,
      [tenantId],
    );
    for (const razonSocial of ['Uno', 'Dos']) {
      await put('root', SIN_TENANT, {
        tenantId: tenantId.toUpperCase(),
        razonSocial,
      }).expect(200);
    }
    expect(await fila(SIN_TENANT)).toMatchObject({
      tenant_id: tenantId,
      razon_social: 'Dos',
    });
  });
});
