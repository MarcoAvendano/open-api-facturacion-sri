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
import { AnulacionesRepository } from '../../src/modules/sri/anulaciones.repository';
import { SriRepositoryService } from '../../src/modules/sri/services/sri-repository.service';
import { SriSoapClient } from '../../src/modules/sri/services/sri-soap.client';
import { XmlStorageService } from '../../src/modules/sri/services/xml-storage.service';
import { SriController } from '../../src/modules/sri/sri.controller';
import { EmisorDeTenantService } from '../../src/modules/sri/services/emisor-de-tenant.service';
import { SriService } from '../../src/modules/sri/sri.service';
import { connectTestDatabase, type TestDatabase } from './connect';
import { VinculoCatalogoService } from '../../src/modules/vinculos/vinculo-catalogo.service';
import { ReferenciaExternaService } from '../../src/modules/sri/referencias/referencia-externa.service';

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
  let db: TestDatabase;
  let app: INestApplication;

  beforeAll(async () => {
    // Pool pequeño: una transacción que pida otra conexión se quedaría colgada
    db = await connectTestDatabase({
      DB_POOL_MAX: 2,
      DB_CONNECTION_TIMEOUT: 5000,
    });
    const module = await Test.createTestingModule({
      imports: [EventOwnerModule],
      controllers: [SriController],
      providers: [
        { provide: EmisorDeTenantService, useValue: {} },
        { provide: ReferenciaExternaService, useValue: {} },
        SriService,
        {
          provide: VinculoCatalogoService,
          useValue: { vincular: jest.fn() },
        },
        SriRepositoryService,
        AnulacionesRepository,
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
         VALUES ($1, $1, '04', '1', '000000001', $2, CURRENT_DATE, 'PENDIENTE', '1710034065')`,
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
    await db.query('DELETE FROM anulacion_solicitudes');
    await http()
      .patch(`/sri/comprobantes/${CLAVES.a}/anular`)
      .set('x-user', 'a')
      .expect(200);
    await http()
      .patch(`/sri/comprobantes/${CLAVES.sinTenant}/anular`)
      .set('x-user', 'root')
      .expect(200);

    const { rows } = await db.query<{ clave_acceso: string; estado: string }>(
      'SELECT clave_acceso, estado FROM comprobantes',
    );
    const porClave = Object.fromEntries(
      rows.map((row) => [row.clave_acceso, row.estado]),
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

  const solicitudesDe = async (claveAcceso: string) =>
    (
      await db.query<{ estado: string; respondido_at: Date | null }>(
        'SELECT estado, respondido_at FROM anulacion_solicitudes WHERE comprobante_clave_acceso = $1',
        [claveAcceso],
      )
    ).rows;
  const comprobanteDe = async (claveAcceso: string) =>
    (
      await db.query<{ estado: string; estado_sri: string | null }>(
        'SELECT estado, estado_sri FROM comprobantes WHERE clave_acceso = $1',
        [claveAcceso],
      )
    ).rows[0];
  const emitidos = () => {
    const emit = jest.spyOn(app.get(EventEmitter2), 'emit');
    emit.mockClear();
    return emit;
  };

  it.each([
    ['aceptar contra rechazar', ['ACEPTADA', 'RECHAZADA']],
    ['aceptar dos veces', ['ACEPTADA', 'ACEPTADA']],
    [
      'muchas respuestas a la vez',
      ['RECHAZADA', 'ACEPTADA', 'RECHAZADA', 'ACEPTADA', 'ACEPTADA'],
    ],
  ])(
    'respuestas simultáneas (%s): solo una vale y nada se contradice',
    async (_caso, respuestas) => {
      for (let ronda = 0; ronda < 5; ronda++) {
        await db.query(
          `UPDATE anulacion_solicitudes SET estado = 'PENDIENTE', respondido_at = NULL`,
        );
        await db.query(
          `UPDATE comprobantes SET estado = 'PENDIENTE', estado_sri = NULL`,
        );
        const emit = emitidos();

        const res = await Promise.all(
          respuestas.map((respuesta) =>
            http()
              .post(`/sri/anulaciones/${SOLICITUDES.a}/responder`)
              .set('x-user', 'a')
              .send({ respuesta }),
          ),
        );

        const exitos = res.filter((r) => r.status === 200);
        expect(exitos).toHaveLength(1);
        const final = (exitos[0].body as { estado: string }).estado;
        for (const r of res.filter((r) => r.status !== 200)) {
          expect(r.status).toBe(400);
          expect((r.body as { message: string }).message).toBe(
            `La solicitud ya fue respondida (estado: ${final})`,
          );
        }
        expect(await solicitudesDe(CLAVES.a)).toEqual([
          { estado: final, respondido_at: expect.any(Date) as Date },
        ]);
        expect((await comprobanteDe(CLAVES.a)).estado).toBe(
          final === 'ACEPTADA' ? 'ANULADO' : 'PENDIENTE',
        );
        expect(emit).toHaveBeenCalledTimes(final === 'ACEPTADA' ? 1 : 0);
      }
    },
  );

  it.each([
    ['con aceptación del receptor', '05', 'PENDIENTE', 'PENDIENTE'],
    ['automáticas (receptor del exterior)', '08', 'ACEPTADA', 'ANULADO'],
  ])(
    'solicitudes simultáneas %s: solo se crea una',
    async (_caso, tipoReceptor, solicitud, comprobante) => {
      for (let ronda = 0; ronda < 5; ronda++) {
        await db.query('DELETE FROM anulacion_solicitudes');
        await db.query(
          `UPDATE comprobantes SET estado = 'PENDIENTE', receptor_tipo_identificacion = $1`,
          [tipoReceptor],
        );
        const emit = emitidos();

        const res = await Promise.all(
          Array.from({ length: 6 }, () =>
            http()
              .post(`/sri/comprobantes/${CLAVES.a}/solicitud-anulacion`)
              .set('x-user', 'a')
              .send({ motivo: 'x' }),
          ),
        );

        expect(res.filter((r) => r.status === 201)).toHaveLength(1);
        for (const r of res.filter((r) => r.status !== 201)) {
          expect(r.status).toBe(400);
          expect((r.body as { message: string }).message).toMatch(
            solicitud === 'PENDIENTE'
              ? /^Ya existe una solicitud de anulación pendiente \(ID: [0-9a-f-]{36}\) para este comprobante\.$/
              : /^El comprobante ya está ANULADO$/,
          );
        }
        expect((await solicitudesDe(CLAVES.a)).map((s) => s.estado)).toEqual([
          solicitud,
        ]);
        expect((await comprobanteDe(CLAVES.a)).estado).toBe(comprobante);
        expect(emit).toHaveBeenCalledTimes(comprobante === 'ANULADO' ? 1 : 0);
      }
    },
  );

  it('una solicitud vencida queda EXPIRADA y no anula el comprobante', async () => {
    await db.query(
      `UPDATE anulacion_solicitudes SET creado_at = now() - interval '40 days'`,
    );
    const res = await responder('a', SOLICITUDES.a).expect(400);

    expect((res.body as { message: string }).message).toBe(
      'El plazo de 5 días hábiles para responder ha expirado.',
    );
    expect((await solicitudesDe(CLAVES.a)).map((s) => s.estado)).toEqual([
      'EXPIRADA',
    ]);
    expect((await comprobanteDe(CLAVES.a)).estado).toBe('PENDIENTE');
  });

  /** Hace fallar toda escritura `momento` mientras corre `accion`. */
  const conFallo = async (momento: string, accion: () => Promise<unknown>) => {
    await db.query(
      `CREATE FUNCTION falla() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'fallo forzado'; END $$`,
    );
    await db.query(
      `CREATE TRIGGER falla BEFORE ${momento} FOR EACH ROW EXECUTE FUNCTION falla()`,
    );
    try {
      await accion();
    } finally {
      await db.query('DROP FUNCTION falla() CASCADE');
    }
  };

  it('si anular el comprobante falla, la solicitud sigue pendiente y no hay evento', async () => {
    const emit = emitidos();
    await conFallo('UPDATE ON comprobantes', () =>
      responder('a', SOLICITUDES.a).expect(500),
    );

    expect((await solicitudesDe(CLAVES.a)).map((s) => s.estado)).toEqual([
      'PENDIENTE',
    ]);
    expect(emit).not.toHaveBeenCalled();
  });

  it('si registrar la anulación automática falla, el comprobante no cambia y no hay evento', async () => {
    await db.query('DELETE FROM anulacion_solicitudes');
    await db.query(
      `UPDATE comprobantes SET estado = 'PENDIENTE', receptor_tipo_identificacion = '08'`,
    );
    const antes = await comprobanteDe(CLAVES.a);
    const emit = emitidos();
    await conFallo('INSERT ON anulacion_solicitudes', () =>
      http()
        .post(`/sri/comprobantes/${CLAVES.a}/solicitud-anulacion`)
        .set('x-user', 'a')
        .send({ motivo: 'x' })
        .expect(500),
    );

    expect(await comprobanteDe(CLAVES.a)).toEqual(antes);
    expect(antes.estado).toBe('PENDIENTE');
    expect(await solicitudesDe(CLAVES.a)).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });

  it.each(['abc', '123', `${id(101)}x`, "' OR 1=1"])(
    'un id de solicitud inválido (%s) responde 400 sin texto de PostgreSQL',
    async (invalido) => {
      for (const call of [responder, consultar]) {
        const res = await call('a', encodeURIComponent(invalido)).expect(400);
        expect(res.body).toEqual({
          statusCode: 400,
          error: 'Bad Request',
          message: 'Validation failed (uuid is expected)',
        });
      }
    },
  );

  it('la solicitud sigue al emisor del comprobante, no al RUC de la clave', async () => {
    // El RUC de la clave de B pasa a ser de un emisor de A
    await db.query(
      `UPDATE emisores SET ruc = '1790000000009' WHERE id = '${id(12)}'`,
    );
    await db.query(
      `UPDATE emisores SET ruc = '${RUC_B}' WHERE id = '${id(11)}'`,
    );
    await consultar('a', SOLICITUDES.b).expect(400);
    await responder('a', SOLICITUDES.b).expect(400);
    await consultar('b', SOLICITUDES.b).expect(200);
  });

  describe('con una solicitud pendiente', () => {
    const anular = (who = 'a') =>
      http().patch(`/sri/comprobantes/${CLAVES.a}/anular`).set('x-user', who);
    const solicitar = () =>
      http()
        .post(`/sri/comprobantes/${CLAVES.a}/solicitud-anulacion`)
        .set('x-user', 'a')
        .send({ motivo: 'x' });
    const reintentar = () =>
      http()
        .post(`/sri/comprobantes/${CLAVES.a}/reintentar`)
        .set('x-user', 'a');
    const mensaje = (res: request.Response) =>
      (res.body as { message: string }).message;
    const estados = async () => ({
      comprobante: (await comprobanteDe(CLAVES.a)).estado,
      solicitudes: (await solicitudesDe(CLAVES.a)).map((s) => s.estado),
    });

    /** El SRI responde `estado`; `durante` corre mientras se espera. */
    const sriResponde = (estado: string, durante?: () => Promise<unknown>) => {
      const enviar = jest.fn(async () => {
        await durante?.();
        return { success: estado === 'AUTORIZADO', estado, mensajes: [] };
      });
      const consultar = jest.fn(async () => {
        await durante?.();
        return { autorizaciones: { autorizacion: { estado } } };
      });
      Object.assign(app.get(SriSoapClient), {
        enviarYAutorizar: enviar,
        autorizarComprobante: consultar,
      });
      return enviar;
    };

    beforeEach(async () => {
      Object.assign(app.get(XmlStorageService), { readXml: () => '<xml/>' });
      await db.query(
        `INSERT INTO comprobante_xmls (comprobante_id, xml_firmado_path)
         SELECT id, 'firmado.xml' FROM comprobantes`,
      );
      await db.query(
        `UPDATE comprobantes SET estado = 'ANULADO' WHERE clave_acceso <> $1`,
        [CLAVES.a],
      );
    });

    it('no se reintenta ni se anula directo, y nada cambia', async () => {
      const enviar = sriResponde('AUTORIZADO');
      const emit = emitidos();
      const antes = await estado();
      for (const res of [
        await reintentar(),
        await anular(),
        await anular('root'),
      ]) {
        expect(res.status).toBe(400);
        expect(mensaje(res)).toBe(
          `El comprobante tiene una solicitud de anulación pendiente (ID: ${SOLICITUDES.a}). Respóndala antes de continuar.`,
        );
      }
      expect(enviar).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      expect(await estado()).toEqual(antes);
    });

    it('la sincronización tampoco lo reenvía', async () => {
      const enviar = sriResponde('AUTORIZADO');
      Object.assign(app.get(SriSoapClient), {
        autorizarComprobante: () => Promise.resolve({}),
      });
      const res = await http()
        .post('/sri/sincronizar')
        .set('x-user', 'root')
        .send({ reintentar: true })
        .expect(200);
      expect(res.body).toMatchObject({ reintentados: 0, errores: 1 });
      expect(enviar).not.toHaveBeenCalled();
      expect((await estados()).comprobante).toBe('PENDIENTE');
    });

    it('la anulación masiva tampoco lo anula', async () => {
      const antes = await estado();
      const res = await http()
        .post('/sri/comprobantes/anulacion-masiva')
        .set('x-user', 'root')
        .send({ clavesAcceso: [CLAVES.a] })
        .expect(200);
      expect(res.body).toMatchObject({ anulados: 0, errores: 1 });
      expect(await estado()).toEqual(antes);
    });

    it.each(['reintento', 'sincronización'])(
      'una respuesta atrasada (%s) no pisa la autorización del SRI',
      async (via) => {
        await db.query('DELETE FROM anulacion_solicitudes');
        const emit = emitidos();
        const autorizar = async () => {
          sriResponde('AUTORIZADO');
          await reintentar().expect(200);
        };
        sriResponde('RECHAZADO', autorizar);
        if (via === 'reintento') {
          const res = await reintentar().expect(200);
          expect(res.body).toMatchObject({
            estado: 'AUTORIZADO',
            mensaje: 'Comprobante autorizado',
          });
        } else {
          const res = await http()
            .post('/sri/sincronizar')
            .set('x-user', 'root')
            .send({ reintentar: true })
            .expect(200);
          expect(res.body).toMatchObject({
            actualizados: 0,
            reintentados: 0,
            errores: 0,
            detalle: [{ estadoSri: 'RECHAZADO', accion: 'SIN_CAMBIOS' }],
          });
        }
        expect(emit.mock.calls.map(([evento]) => evento)).toEqual([
          'comprobante.autorizado',
        ]);
        expect((await estados()).comprobante).toBe('AUTORIZADO');
        await solicitar().expect(400);
      },
    );

    it.each([
      ['AUTORIZADO', 'comprobante.autorizado'],
      ['DEVUELTA', 'comprobante.rechazado'],
      ['NO AUTORIZADO', 'comprobante.rechazado'],
      ['EN PROCESO', null],
    ])('un reintento que termina %s avisa %s', async (final, evento) => {
      await db.query('DELETE FROM anulacion_solicitudes');
      sriResponde(final);
      const emit = emitidos();
      await reintentar().expect(200);
      expect((await estados()).comprobante).toBe(final);
      expect(emit.mock.calls).toEqual(
        evento
          ? [
              [
                evento,
                expect.objectContaining({
                  emisorId: id(11),
                  claveAcceso: CLAVES.a,
                  tipoComprobante: '04',
                }),
              ],
            ]
          : [],
      );
    });

    it('dos reintentos cruzados avisan la autorización una sola vez', async () => {
      await db.query('DELETE FROM anulacion_solicitudes');
      const emit = emitidos();
      sriResponde('AUTORIZADO', async () => {
        sriResponde('AUTORIZADO');
        await reintentar().expect(200);
      });
      await reintentar().expect(200);
      expect(emit).toHaveBeenCalledTimes(1);
    });

    it('un reintento sin respuesta del SRI no avisa', async () => {
      await db.query('DELETE FROM anulacion_solicitudes');
      const emit = emitidos();
      sriResponde('AUTORIZADO', () => Promise.reject(new Error('timeout')));
      await reintentar().expect(500);
      expect(emit).not.toHaveBeenCalled();
      expect((await estados()).comprobante).toBe('PENDIENTE');
    });

    it('una solicitud respondida permite reintentar', async () => {
      sriResponde('AUTORIZADO');
      await db.query(`UPDATE anulacion_solicitudes SET estado = 'RECHAZADA'`);
      await reintentar().expect(200);
      expect((await estados()).comprobante).toBe('AUTORIZADO');
    });

    it('una solicitud vencida no bloquea, y ya no se puede aceptar', async () => {
      await db.query(
        `UPDATE anulacion_solicitudes SET creado_at = now() - interval '40 days'`,
      );
      sriResponde('DEVUELTA');
      await reintentar().expect(200);
      await anular().expect(200);
      await responder('a', SOLICITUDES.a).expect(400);
      expect(await estados()).toEqual({
        comprobante: 'ANULADO',
        solicitudes: ['EXPIRADA'],
      });
    });

    it.each(['reintento', 'sincronización'])(
      'si el SRI autoriza por %s, la solicitud ya no se puede aceptar',
      async (via) => {
        await db.query('DELETE FROM anulacion_solicitudes');
        let solicitud = '';
        sriResponde('AUTORIZADO', async () => {
          const res = await solicitar().expect(201);
          solicitud = (res.body as { id: string }).id;
        });
        if (via === 'reintento') await reintentar().expect(200);
        else
          await http()
            .post('/sri/sincronizar')
            .set('x-user', 'root')
            .send({})
            .expect(200);

        const emit = emitidos();
        const res = await responder('a', solicitud).expect(400);
        expect(mensaje(res)).toBe(
          'No se puede anular un comprobante AUTORIZADO. Emita una nota de crédito.',
        );
        expect(emit).not.toHaveBeenCalled();
        expect(await estados()).toEqual({
          comprobante: 'AUTORIZADO',
          solicitudes: ['PENDIENTE'],
        });

        await http()
          .post(`/sri/anulaciones/${solicitud}/responder`)
          .set('x-user', 'a')
          .send({ respuesta: 'RECHAZADA' })
          .expect(200);
        expect((await estados()).comprobante).toBe('AUTORIZADO');
      },
    );

    it.each([
      ['reintento', 'DEVUELTA', 'ANULADO'],
      ['reintento', 'AUTORIZADO', 'AUTORIZADO'],
      ['sincronización', 'RECHAZADO', 'ANULADO'],
      ['sincronización', 'AUTORIZADO', 'AUTORIZADO'],
    ])(
      'anulado durante un %s que responde %s: queda %s',
      async (via, respuesta, final) => {
        await db.query('DELETE FROM anulacion_solicitudes');
        const emit = emitidos();
        sriResponde(respuesta, () => anular().expect(200));
        if (via === 'reintento') {
          const res = await reintentar().expect(200);
          expect((res.body as { estado: string }).estado).toBe(final);
        } else {
          await http()
            .post('/sri/sincronizar')
            .set('x-user', 'root')
            .send({})
            .expect(200);
        }
        expect((await estados()).comprobante).toBe(final);
        expect(emit.mock.calls.map(([evento]) => evento)).toEqual(
          final === 'AUTORIZADO'
            ? ['comprobante.anulado', 'comprobante.autorizado']
            : ['comprobante.anulado'],
        );
      },
    );

    it('anular directo contra solicitar a la vez: solo una vale', async () => {
      for (let ronda = 0; ronda < 5; ronda++) {
        await db.query('DELETE FROM anulacion_solicitudes');
        await db.query(
          `UPDATE comprobantes SET estado = 'PENDIENTE' WHERE clave_acceso = $1`,
          [CLAVES.a],
        );
        const emit = emitidos();
        const res = await Promise.all([
          anular(),
          solicitar(),
          anular(),
          solicitar(),
        ]);
        expect(res.filter((r) => r.status < 300)).toHaveLength(1);
        expect(res.filter((r) => r.status === 400)).toHaveLength(3);
        const final = await estados();
        expect([
          { comprobante: 'ANULADO', solicitudes: [] },
          { comprobante: 'PENDIENTE', solicitudes: ['PENDIENTE'] },
        ]).toContainEqual(final);
        expect(emit).toHaveBeenCalledTimes(
          final.comprobante === 'ANULADO' ? 1 : 0,
        );
      }
    });

    it('aceptar informa el estado que tenía el comprobante', async () => {
      const emit = emitidos();
      await responder('a', SOLICITUDES.a).expect(200);
      expect(emit.mock.calls).toEqual([
        [
          'comprobante.anulado',
          {
            claveAcceso: CLAVES.a,
            tipoComprobante: '04',
            estadoAnterior: 'PENDIENTE',
          },
        ],
      ]);
    });
  });

  it('cada usuario sincroniza solo lo suyo', async () => {
    const consultar = jest.fn(() =>
      Promise.resolve({
        autorizaciones: { autorizacion: { estado: 'AUTORIZADO' } },
      }),
    );
    Object.assign(app.get(SriSoapClient), { autorizarComprobante: consultar });
    const sincronizar = async (who: string, body: object) => {
      await db.query(`UPDATE comprobantes SET estado = 'PENDIENTE'`);
      consultar.mockClear();
      const res = await http()
        .post('/sri/sincronizar')
        .set('x-user', who)
        .send(body)
        .expect(200);
      const { rows } = await db.query<{ clave_acceso: string }>(
        `SELECT clave_acceso FROM comprobantes WHERE estado = 'AUTORIZADO'`,
      );
      const autorizadas = rows.map((r) => r.clave_acceso).sort();
      const informadas = (
        res.body as { detalle: { claveAcceso: string }[] }
      ).detalle.map((d) => d.claveAcceso);
      expect(informadas.sort()).toEqual(autorizadas);
      expect(consultar.mock.calls.flat().sort()).toEqual(autorizadas);
      return autorizadas;
    };

    expect(await sincronizar('a', { rucEmisor: RUC_A })).toEqual([CLAVES.a]);
    // El filtro no se puede ampliar desde el cuerpo
    expect(
      await sincronizar('a', { rucEmisor: RUC_A, emisorIds: [id(12)] }),
    ).toEqual([CLAVES.a]);
    expect(await sincronizar('root', { rucEmisor: RUC_B })).toEqual([CLAVES.b]);

    // Comprobante de otro tenant cuya clave lleva el RUC de A
    const ajena = clave(RUC_A, 2);
    await db.query(
      `INSERT INTO comprobantes (emisor_id, punto_emision_id, tipo_comprobante, ambiente, secuencial, clave_acceso, fecha_emision, estado)
       VALUES ('${id(12)}', '${id(12)}', '04', '1', '000000002', $1, CURRENT_DATE, 'PENDIENTE')`,
      [ajena],
    );
    expect(await sincronizar('a', { rucEmisor: RUC_A })).toEqual([CLAVES.a]);
    await db.query('DELETE FROM comprobantes WHERE clave_acceso = $1', [ajena]);

    // `emisorIds` es interno: en el cuerpo se ignora
    for (const emisorIds of [[id(12)], 'abc']) {
      expect(await sincronizar('root', { emisorIds })).toEqual(
        Object.values(CLAVES).sort(),
      );
      expect(
        await sincronizar('root', { rucEmisor: RUC_B, emisorIds }),
      ).toEqual([CLAVES.b]);
    }

    expect(await sincronizar('root', {})).toEqual(Object.values(CLAVES).sort());
    for (const [who, body] of [
      ['a', { rucEmisor: RUC_B }],
      ['a', {}],
      ['none', { rucEmisor: RUC_A }],
    ] as const) {
      await http()
        .post('/sri/sincronizar')
        .set('x-user', who)
        .send(body)
        .expect(403);
    }
  });

  it('cada usuario lista solo lo suyo; sin tenant, nada', async () => {
    const claves = async (who: string) => {
      const res = await http()
        .get('/sri/comprobantes')
        .set('x-user', who)
        .expect(200);
      const body = res.body as {
        data: { claveAcceso: string }[];
        meta: unknown;
      };
      return { claves: body.data.map((c) => c.claveAcceso).sort(), body };
    };
    expect((await claves('a')).claves).toEqual([CLAVES.a]);
    expect((await claves('b')).claves).toEqual([CLAVES.b]);
    expect((await claves('root')).claves).toEqual(Object.values(CLAVES).sort());
    expect((await claves('none')).body).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
  });
});
