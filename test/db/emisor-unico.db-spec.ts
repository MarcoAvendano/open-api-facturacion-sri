import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createCache } from 'cache-manager';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { EmisionCacheService } from '../../src/common/cache/emision-cache.service';
import { EncryptionService } from '../../src/common/services/encryption.service';
import { DatabaseService } from '../../src/database';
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
const DE_A = id(11);
const LIBRE = id(12);
const OTRO_LIBRE = id(13);
const MENSAJE = 'El tenant ya tiene un emisor';

const USERS: Record<string, JwtPayload> = {
  a: { sub: 'u', email: 'a@t.com', rol: UserRole.ADMIN, tenantId: A },
  root: {
    sub: 'r',
    email: 'r@t.com',
    rol: UserRole.SUPERADMIN,
    tenantId: null,
  },
};

describe('Un emisor por tenant', () => {
  let db: TestDatabase;
  let app: INestApplication;
  let service: EmisoresService;
  let repository: EmisoresRepository;
  let deInit: unknown;

  const filas = async () =>
    (
      await db.query<Record<string, unknown>>(
        'SELECT * FROM emisores ORDER BY id',
      )
    ).rows;
  const esquema = async () => ({
    constraints: (
      await db.query<Record<string, string>>(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
         WHERE conrelid = 'public.emisores'::regclass ORDER BY conname`,
      )
    ).rows,
    indices: (
      await db.query<Record<string, string>>(
        `SELECT indexname, indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'emisores' ORDER BY indexname`,
      )
    ).rows,
  });
  const http = () => request(app.getHttpServer() as App);
  const alta = (who: string, ruc: string, tenantId?: string) =>
    http().post('/emisores').set('x-user', who).send({
      ruc,
      razonSocial: 'Nuevo',
      direccionMatriz: 'Quito',
      ambiente: EmisorAmbiente.PRUEBAS,
      tenantId,
    });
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
  const crear = (ruc: string, tenantId: string) =>
    service.create({
      ruc,
      razonSocial: 'Nuevo',
      direccionMatriz: 'Quito',
      ambiente: EmisorAmbiente.PRUEBAS,
      tenantId,
    });
  const unaGana = (resultados: PromiseSettledResult<unknown>[]) => {
    expect(resultados.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    return (
      resultados.find((r) => r.status === 'rejected') as PromiseRejectedResult
    ).reason as unknown;
  };

  beforeAll(async () => {
    db = await connectTestDatabase();
    deInit = await esquema();
    const module = await Test.createTestingModule({
      controllers: [EmisoresController],
      providers: [
        EmisoresService,
        EmisoresRepository,
        { provide: DatabaseService, useValue: db },
        {
          provide: EmisionCacheService,
          useValue: new EmisionCacheService(createCache()),
        },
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
    await app.close();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants, emisores CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${A}', 'A'), ('${B}', 'B')`,
    );
    await db.query(
      `INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz) VALUES
        ('${DE_A}', '${A}', '1000000000001', 'De A', 'Quito'),
        ('${LIBRE}', NULL, '2000000000001', 'Libre', 'Quito'),
        ('${OTRO_LIBRE}', NULL, '3000000000001', 'Otro', 'Quito')`,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe.each(['ACTIVO', 'INACTIVO'])('con un emisor %s', (estado) => {
    beforeEach(async () => {
      await db.query('UPDATE emisores SET estado = $1 WHERE id = $2', [
        estado,
        DE_A,
      ]);
    });

    it.each(['a', 'root'])('el alta de %s responde 409', async (who) => {
      const antes = await filas();
      const res = await alta(who, '4000000000001', A).expect(409);
      expect(mensaje(res)).toBe(MENSAJE);
      expect(await filas()).toEqual(antes);
    });

    it('asignar otro emisor responde 409 y no aplica nada', async () => {
      const antes = await filas();
      const res = await http()
        .put(`/emisores/${LIBRE}`)
        .set('x-user', 'root')
        .send({ tenantId: A, razonSocial: 'No' })
        .expect(409);
      expect(mensaje(res)).toBe(MENSAJE);
      expect(await filas()).toEqual(antes);
    });
  });

  it('los emisores sin tenant no cuentan', async () => {
    await alta('root', '4000000000001').expect(201);
    await alta('root', '5000000000001').expect(201);
    expect((await filas()).filter((f) => f.tenant_id === null)).toHaveLength(4);
  });

  it('un RUC repetido sigue respondiendo 400 aunque el tenant tenga emisor', async () => {
    const antes = await filas();
    const res = await alta('a', '1000000000001').expect(400);
    expect(mensaje(res)).toBe('Ya existe un emisor con RUC 1000000000001');
    expect(await filas()).toEqual(antes);
  });

  it('de dos altas simultáneas en un tenant gana una y la otra recibe 409', async () => {
    juntar('findByRuc');
    const motivo = unaGana(
      await Promise.allSettled([
        crear('4000000000001', B),
        crear('5000000000001', B),
      ]),
    );
    expect(motivo).toMatchObject({ status: 409, message: MENSAJE });
    expect((await filas()).filter((f) => f.tenant_id === B)).toHaveLength(1);
  });

  // PostgreSQL informa primero la restricción más antigua: el 400 no puede depender de eso
  it('el RUC repetido gana aunque su restricción sea posterior', async () => {
    await db.query(
      `ALTER TABLE emisores DROP CONSTRAINT emisores_ruc_key;
       ALTER TABLE emisores ADD CONSTRAINT emisores_ruc_key UNIQUE (ruc);`,
    );
    juntar('findByRuc');
    const motivo = unaGana(
      await Promise.allSettled([
        crear('4000000000001', B),
        crear('4000000000001', B),
      ]),
    );
    expect(motivo).toMatchObject({
      status: 400,
      message: 'Ya existe un emisor con RUC 4000000000001',
    });
  });

  it('de dos asignaciones simultáneas a un tenant gana una', async () => {
    juntar('findById');
    const motivo = unaGana(
      await Promise.allSettled(
        [LIBRE, OTRO_LIBRE].map((emisor) =>
          service.update(emisor, { tenantId: B }),
        ),
      ),
    );
    expect(motivo).toMatchObject({ status: 409, message: MENSAJE });
    expect((await filas()).filter((f) => f.tenant_id === B)).toHaveLength(1);
  });

  describe('database/actualizaciones/emisor-unico-por-tenant.sql', () => {
    const actualizar = () =>
      db.query(
        readFileSync(
          join(
            __dirname,
            '../../database/actualizaciones/emisor-unico-por-tenant.sql',
          ),
          'utf8',
        ),
      );

    beforeEach(async () => {
      // Reconstruye el esquema anterior
      await db.query(
        `ALTER TABLE emisores DROP CONSTRAINT IF EXISTS emisores_tenant_id_key;
         CREATE INDEX IF NOT EXISTS idx_emisores_tenant ON public.emisores USING btree (tenant_id);`,
      );
    });

    it('con varios emisores por tenant falla, los lista y no cambia nada', async () => {
      await db.query(
        `INSERT INTO emisores (tenant_id, ruc, razon_social, direccion_matriz, estado) VALUES
          ('${A}', '4000000000001', 'x', 'Q', 'INACTIVO'),
          ('${B}', '5000000000001', 'x', 'Q', 'ACTIVO'),
          ('${B}', '6000000000001', 'x', 'Q', 'ACTIVO')`,
      );
      const antes = { esquema: await esquema(), filas: await filas() };

      await expect(actualizar()).rejects.toMatchObject({
        code: 'P0001',
        message: expect.stringMatching(
          new RegExp(
            `${A} \\(1000000000001, 4000000000001\\).*${B} \\(5000000000001, 6000000000001\\)`,
          ),
        ) as string,
      });
      expect({ esquema: await esquema(), filas: await filas() }).toEqual(antes);
    });

    it('deja emisores como init.sql y se puede repetir sin tocar filas', async () => {
      const antes = await filas();
      for (let vez = 0; vez < 2; vez++) {
        await actualizar();
        expect(await esquema()).toEqual(deInit);
        expect(await filas()).toEqual(antes);
      }
    });
  });
});
