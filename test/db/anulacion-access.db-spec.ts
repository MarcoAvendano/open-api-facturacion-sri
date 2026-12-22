import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { EventOwnerModule } from '../../src/common/events/event-owner.module';
import { DatabaseService } from '../../src/database';
import { JwtAuthGuard } from '../../src/modules/auth/guards/jwt-auth.guard';
import { UserRole, type JwtPayload } from '../../src/modules/auth/dto/auth.dto';
import { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import { EmisoresService } from '../../src/modules/emisores/emisores.service';
import { SriRepositoryService } from '../../src/modules/sri/services/sri-repository.service';
import { SriController } from '../../src/modules/sri/sri.controller';
import { SriService } from '../../src/modules/sri/sri.service';
import { connectTestDatabase } from './connect';

const id = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const A = id(1);
const B = id(2);
const RUC_A = '1790000000001';
const RUC_B = '1790000000002';
const RUC_SIN_TENANT = '1790000000003';

/** Clave de una nota de crédito con dígito verificador válido. */
function clave(ruc: string, n: number): string {
  const base = `0101202604${ruc}1001001${String(n).padStart(9, '0')}123456781`;
  let suma = 0;
  [...base].reverse().forEach((d, i) => (suma += Number(d) * (2 + (i % 6))));
  const digito = 11 - (suma % 11);
  return base + (digito === 11 ? 0 : digito === 10 ? 1 : digito);
}

const user = (tenantId: string | null, rol = UserRole.ADMIN): JwtPayload => ({
  sub: 'u',
  email: 'u@test.com',
  rol,
  tenantId,
});
const USERS: Record<string, JwtPayload> = {
  a: user(A),
  b: user(B),
  none: user(null),
  root: user(null, UserRole.SUPERADMIN),
};

const CLAVES = {
  a: clave(RUC_A, 1),
  b: clave(RUC_B, 1),
  sinTenant: clave(RUC_SIN_TENANT, 1),
};
const SOLICITUDES = { a: id(101), b: id(102), sinTenant: id(103) };
const INEXISTENTE = id(999);

describe('Acceso a la anulación de comprobantes', () => {
  let db: DatabaseService;
  let app: INestApplication;

  beforeAll(async () => {
    db = await connectTestDatabase();
    const module = await Test.createTestingModule({
      imports: [EventOwnerModule],
      controllers: [SriController],
      providers: [
        SriService,
        SriRepositoryService,
        EmisoresService,
        EmisoresRepository,
        {
          provide: CACHE_MANAGER,
          useValue: { get: jest.fn(), set: jest.fn() },
        },
      ],
    })
      .useMocker(() => ({
        get: (_key: string, defaultValue?: unknown) => defaultValue,
        emit: jest.fn(),
      }))
      .overrideProvider(DatabaseService)
      .useValue(db)
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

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
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants, emisores, anulacion_solicitudes CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${A}', 'A'), ('${B}', 'B')`,
    );
    await db.query(
      `INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz) VALUES
        ('${id(11)}', '${A}', '${RUC_A}', 'A', 'Quito'),
        ('${id(12)}', '${B}', '${RUC_B}', 'B', 'Quito'),
        ('${id(13)}', NULL, '${RUC_SIN_TENANT}', 'C', 'Quito')`,
    );
    await db.query(
      `INSERT INTO establecimientos (id, emisor_id, codigo, direccion)
       SELECT id, id, '001', 'Quito' FROM emisores`,
    );
    await db.query(
      `INSERT INTO puntos_emision (id, establecimiento_id, codigo)
       SELECT id, id, '001' FROM establecimientos`,
    );
    for (const [key, emisor] of [
      ['a', 11],
      ['b', 12],
      ['sinTenant', 13],
    ] as const) {
      await db.query(
        `INSERT INTO comprobantes (emisor_id, punto_emision_id, tipo_comprobante, ambiente, secuencial, clave_acceso, fecha_emision, estado, receptor_identificacion)
         VALUES ($1, $1, '04', '1', '000000001', $2, CURRENT_DATE, 'AUTORIZADO', '1710034065')`,
        [id(emisor), CLAVES[key]],
      );
      await db.query(
        `INSERT INTO anulacion_solicitudes (id, comprobante_clave_acceso, tipo_comprobante, emisor_ruc, receptor_identificacion)
         VALUES ($1, $2, '04', $3, '1710034065')`,
        [SOLICITUDES[key], CLAVES[key], CLAVES[key].slice(10, 23)],
      );
    }
  });

  const http = () => request(app.getHttpServer() as App);
  const estado = async () => {
    const { rows } = await db.query<{ clave_acceso: string; estado: string }>(
      `SELECT c.clave_acceso, c.estado, c.updated_at, s.estado AS solicitud, s.actualizado_at,
              (SELECT count(*)::int FROM anulacion_solicitudes) AS solicitudes
       FROM comprobantes c JOIN anulacion_solicitudes s ON s.comprobante_clave_acceso = c.clave_acceso
       ORDER BY 1`,
    );
    return rows;
  };
  const responder = (who: string, solicitud: string) =>
    http()
      .post(`/sri/anulaciones/${solicitud}/responder`)
      .set('x-user', who)
      .send({ respuesta: 'ACEPTADA' });
  const consultar = (who: string, solicitud: string) =>
    http().get(`/sri/anulaciones/${solicitud}`).set('x-user', who);

  const ajenos = [
    ['a', 'b'],
    ['b', 'a'],
    ['none', 'a'],
    ['a', 'sinTenant'],
    ['none', 'sinTenant'],
  ] as const;

  it.each(ajenos)(
    'usuario %s no distingue la solicitud de %s de una inexistente ni la cambia',
    async (who, key) => {
      const antes = await estado();
      for (const call of [responder, consultar]) {
        const ajena = await call(who, SOLICITUDES[key]);
        const inexistente = await call(who, INEXISTENTE);
        const sinId = (res: request.Response) =>
          JSON.stringify(res.body).replace(/[0-9a-f-]{36}/, 'ID');

        expect(ajena.status).toBe(400);
        expect(inexistente.status).toBe(400);
        expect(sinId(ajena)).toBe(sinId(inexistente));
      }
      expect(await estado()).toEqual(antes);
    },
  );

  it.each([
    ['a', 'a'],
    ['b', 'b'],
    ['root', 'a'],
    ['root', 'sinTenant'],
  ] as const)(
    'usuario %s consulta y acepta la solicitud de %s',
    async (who, key) => {
      const res = await consultar(who, SOLICITUDES[key]).expect(200);
      expect(res.body).toMatchObject({
        id: SOLICITUDES[key],
        comprobanteClaveAcceso: CLAVES[key],
        estado: 'PENDIENTE',
      });
      await responder(who, SOLICITUDES[key]).expect(200);

      const anulados = (await estado())
        .filter((row) => row.estado === 'ANULADO')
        .map((row) => row.clave_acceso);
      expect(anulados).toEqual([CLAVES[key]]);
    },
  );

  it.each(ajenos)(
    'usuario %s no puede anular ni solicitar la anulación del comprobante de %s',
    async (who, key) => {
      const antes = await estado();
      await http()
        .patch(`/sri/comprobantes/${CLAVES[key]}/anular`)
        .set('x-user', who)
        .expect(403);
      await http()
        .post(`/sri/comprobantes/${CLAVES[key]}/solicitud-anulacion`)
        .set('x-user', who)
        .send({ motivo: 'x' })
        .expect(403);
      expect(await estado()).toEqual(antes);
    },
  );

  it('el emisor y SUPERADMIN pueden anular un comprobante no autorizado', async () => {
    await db.query(`UPDATE comprobantes SET estado = 'PENDIENTE'`);
    await http()
      .patch(`/sri/comprobantes/${CLAVES.a}/anular`)
      .set('x-user', 'a')
      .expect(200);
    await http()
      .patch(`/sri/comprobantes/${CLAVES.sinTenant}/anular`)
      .set('x-user', 'root')
      .expect(200);

    const porClave = Object.fromEntries(
      (await estado()).map((row) => [row.clave_acceso, row.estado]),
    );
    expect(porClave).toEqual({
      [CLAVES.a]: 'ANULADO',
      [CLAVES.b]: 'PENDIENTE',
      [CLAVES.sinTenant]: 'ANULADO',
    });
  });

  it.each(ajenos)(
    'las llamadas de %s sobre %s no emiten eventos',
    async (who, key) => {
      const emit = jest.spyOn(app.get(EventEmitter2), 'emit');
      emit.mockClear();
      await http()
        .patch(`/sri/comprobantes/${CLAVES[key]}/anular`)
        .set('x-user', who)
        .expect(403);
      await responder(who, SOLICITUDES[key]).expect(400);
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it('con un RUC compartido, la solicitud sigue al emisor del comprobante', async () => {
    await db.query(
      `INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz)
       VALUES ('${id(14)}', '${A}', '${RUC_B}', 'D', 'Quito')`,
    );
    await consultar('a', SOLICITUDES.b).expect(400);
    await responder('a', SOLICITUDES.b).expect(400);
    await consultar('b', SOLICITUDES.b).expect(200);
  });
});
