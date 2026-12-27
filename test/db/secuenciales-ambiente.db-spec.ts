import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { createCache, type Cache } from 'cache-manager';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { EmisionCacheService } from '../../src/common/cache/emision-cache.service';
import { EncryptionService } from '../../src/common/services/encryption.service';
import { DatabaseService } from '../../src/database';
import { UserRole } from '../../src/modules/auth/dto/auth.dto';
import { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import { EmisoresService } from '../../src/modules/emisores/emisores.service';
import { PuntosEmisionController } from '../../src/modules/puntos-emision/puntos-emision.controller';
import { PuntosEmisionRepository } from '../../src/modules/puntos-emision/puntos-emision.repository';
import { PuntosEmisionService } from '../../src/modules/puntos-emision/puntos-emision.service';
import { SecuencialesController } from '../../src/modules/puntos-emision/secuenciales.controller';
import { Ambiente } from '../../src/modules/sri/constants';
import { SriRepositoryService } from '../../src/modules/sri/services/sri-repository.service';
import { connectTestDatabase, type TestDatabase } from './connect';

const EMISOR = '00000000-0000-4000-8000-000000000001';
const TIPOS = ['01', '04', '05', '06', '07'];

describe('Secuenciales por ambiente', () => {
  let db: TestDatabase;
  let app: INestApplication;
  let sri: SriRepositoryService;
  let punto: string;

  const filas = async () =>
    (
      await db.query<Record<string, unknown>>(
        `SELECT * FROM secuenciales
         ORDER BY punto_emision_id, tipo_comprobante, ambiente`,
      )
    ).rows;
  /** `tipo/ambiente=contador` de cada fila. */
  const contadores = async () =>
    (await filas()).map(
      (f) =>
        `${f.tipo_comprobante as string}/${f.ambiente as string}=${f.ultimo_secuencial as number}`,
    );
  const http = () => request(app.getHttpServer() as App);
  const base = () => `/emisores/secuenciales/${EMISOR}`;
  const puntos = () => `/emisores/puntos-emision/${EMISOR}`;
  const emisorEn = (ambiente: string | null) =>
    db.query('UPDATE emisores SET ambiente = $1', [ambiente]);

  beforeAll(async () => {
    db = await connectTestDatabase();
    sri = new SriRepositoryService(
      db,
      { get: (_key: string, value?: unknown) => value } as ConfigService,
      {} as Cache,
    );
    const module = await Test.createTestingModule({
      controllers: [PuntosEmisionController, SecuencialesController],
      providers: [
        PuntosEmisionService,
        PuntosEmisionRepository,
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
    app = module.createNestApplication({ logger: false });
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { sub: 'r', rol: UserRole.SUPERADMIN, tenantId: null };
      next();
    });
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
    await db.query('TRUNCATE emisores CASCADE');
    await db.query(
      `INSERT INTO emisores (id, ruc, razon_social, direccion_matriz)
       VALUES ('${EMISOR}', '1790000000001', 'A', 'Quito')`,
    );
    const res = await http()
      .post(puntos())
      .send({
        establecimiento: '001',
        puntoEmision: '001',
        direccionEstablecimiento: 'Quito',
      })
      .expect(201);
    punto = (res.body as { id: string }).id;
  });

  it('un punto nuevo tiene un contador en 0 por tipo y ambiente', async () => {
    expect(await contadores()).toEqual(
      TIPOS.flatMap((t) => [`${t}/1=0`, `${t}/2=0`]),
    );
  });

  it('cada ambiente avanza su propio contador', async () => {
    const siguiente = (ambiente: Ambiente) =>
      sri.getNextSecuencial(punto, '01', ambiente);
    expect(await siguiente(Ambiente.PRUEBAS)).toBe('000000001');
    expect(await siguiente(Ambiente.PRUEBAS)).toBe('000000002');
    expect(await siguiente(Ambiente.PRODUCCION)).toBe('000000001');
    expect((await contadores()).slice(0, 2)).toEqual(['01/1=2', '01/2=1']);
  });

  it('PostgreSQL rechaza otro ambiente y un contador repetido', async () => {
    const insertar = (ambiente: string) =>
      db.query(
        `INSERT INTO secuenciales (punto_emision_id, tipo_comprobante, ambiente)
         VALUES ($1, '01', $2)`,
        [punto, ambiente],
      );
    await expect(insertar('3')).rejects.toMatchObject({
      constraint: 'secuenciales_ambiente_check',
    });
    await expect(insertar('2')).rejects.toMatchObject({
      constraint: 'secuenciales_punto_tipo_ambiente_key',
    });
  });

  type Secuencial = {
    ambiente: string;
    tipoComprobante: string;
    ultimoSecuencial: number;
  };
  /** Las respuestas de cada ruta que muestra contadores, como `ambiente:valor` de la factura. */
  const lecturas = async (query: string) => {
    const lista = async (url: string) =>
      ((await http().get(url).expect(200)).body as Secuencial[]).map(
        (s) => `${s.ambiente}:${s.tipoComprobante}:${s.ultimoSecuencial}`,
      );
    const mapa = (body: unknown) =>
      (body as { secuenciales: Record<string, number> }).secuenciales['01'];
    const uno = (await http().get(`${puntos()}/${punto}${query}`).expect(200))
      .body as unknown;
    const todos = (await http().get(`${puntos()}${query}`).expect(200))
      .body as unknown[];
    const cambio = (
      await http()
        .put(`${puntos()}/${punto}${query}`)
        .send({ descripcion: 'x' })
        .expect(200)
    ).body as unknown;
    return {
      porEmisor: await lista(`${base()}${query}`),
      porPunto: await lista(`${base()}/${punto}${query}`),
      mapas: [mapa(uno), mapa(todos[0]), mapa(cambio)],
    };
  };
  const de = (ambiente: string, factura: number) => {
    const lista = TIPOS.map(
      (t) => `${ambiente}:${t}:${t === '01' ? factura : 0}`,
    );
    return {
      porEmisor: lista,
      porPunto: lista,
      mapas: [factura, factura, factura],
    };
  };

  it.each([
    ['1', '', '1', 11],
    ['2', '', '2', 22],
    [null, '', '1', 11],
    ['1', '?ambiente=2', '2', 22],
    ['2', '?ambiente=1', '1', 11],
  ])(
    'emisor %j con query "%s" muestra solo el ambiente %s',
    async (delEmisor, query, ambiente, factura) => {
      await db.query(
        `UPDATE secuenciales SET ultimo_secuencial = 11 * ambiente::int
         WHERE tipo_comprobante = '01'`,
      );
      await emisorEn(delEmisor);
      expect(await lecturas(query)).toEqual(de(ambiente, factura));
    },
  );

  it('alta e inactivación devuelven el ambiente pedido', async () => {
    await db.query(
      `UPDATE secuenciales SET ultimo_secuencial = 9 WHERE ambiente = '2'`,
    );
    const inactivo = await http()
      .delete(`${puntos()}/${punto}?ambiente=2`)
      .expect(200);
    expect(inactivo.body).toMatchObject({ secuenciales: { '01': 9 } });
    const nuevo = await http()
      .post(`${puntos()}?ambiente=2`)
      .send({ establecimiento: '001', puntoEmision: '002' })
      .expect(201);
    expect(nuevo.body).toMatchObject({ secuenciales: { '01': 0 } });
  });

  it.each([
    ['1', '', '1'],
    ['2', '', '2'],
    ['1', '?ambiente=2', '2'],
  ])(
    'PATCH con emisor %s y query "%s" cambia solo el ambiente %s',
    async (delEmisor, query, ambiente) => {
      await emisorEn(delEmisor);
      const res = await http()
        .patch(`${base()}/${punto}/01${query}`)
        .send({ ultimoSecuencial: 50 })
        .expect(200);
      expect(res.body).toMatchObject({ ambiente, ultimoSecuencial: 50 });
      expect((await contadores()).filter((c) => !c.endsWith('=0'))).toEqual([
        `01/${ambiente}=50`,
      ]);
    },
  );

  it.each(['3', '', 'pruebas', '1&ambiente=2'])(
    'ambiente=%s responde 400 y no escribe',
    async (valor) => {
      const antes = await filas();
      await http().get(`${base()}?ambiente=${valor}`).expect(400);
      await http().get(`${puntos()}?ambiente=${valor}`).expect(400);
      await http()
        .patch(`${base()}/${punto}/01?ambiente=${valor}`)
        .send({ ultimoSecuencial: 5 })
        .expect(400);
      expect(await filas()).toEqual(antes);
    },
  );

  it('otros parámetros de consulta siguen sin rechazarse', async () => {
    await http().get(`${base()}?t=123`).expect(200);
    await http().get(`${puntos()}?t=123`).expect(200);
  });

  describe('database/actualizaciones/secuenciales-por-ambiente.sql', () => {
    let deInit: unknown;
    const esquema = async () => ({
      columnas: (
        await db.query<Record<string, unknown>>(
          // Sin ordinal_position: cuenta las columnas borradas al preparar el test
          `SELECT column_name, data_type,
                  character_maximum_length, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'secuenciales'
           ORDER BY ordinal_position`,
        )
      ).rows,
      constraints: (
        await db.query<Record<string, string>>(
          `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
           WHERE conrelid = 'public.secuenciales'::regclass ORDER BY conname`,
        )
      ).rows,
      indices: (
        await db.query<Record<string, string>>(
          `SELECT indexname, indexdef FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = 'secuenciales'
           ORDER BY indexname`,
        )
      ).rows,
    });
    const actualizar = () =>
      db.query(
        readFileSync(
          join(
            __dirname,
            '../../database/actualizaciones/secuenciales-por-ambiente.sql',
          ),
          'utf8',
        ),
      );

    beforeAll(async () => {
      deInit = await esquema();
    });

    beforeEach(async () => {
      // Reconstruye el esquema anterior, con contadores ya avanzados
      await db.query(
        `DELETE FROM secuenciales WHERE ambiente = '2';
         ALTER TABLE secuenciales DROP COLUMN ambiente;
         ALTER TABLE secuenciales ADD CONSTRAINT secuenciales_punto_emision_id_tipo_comprobante_key
           UNIQUE (punto_emision_id, tipo_comprobante);
         UPDATE secuenciales SET ultimo_secuencial = tipo_comprobante::int * 10,
           updated_at = '2020-01-01';`,
      );
    });

    it('copia cada contador a ambos ambientes y queda como init.sql', async () => {
      await actualizar();
      expect(await contadores()).toEqual(
        TIPOS.flatMap((t) => [
          `${t}/1=${Number(t) * 10}`,
          `${t}/2=${Number(t) * 10}`,
        ]),
      );
      for (const fila of await filas()) {
        expect(fila.updated_at).toEqual(new Date('2020-01-01'));
      }
      expect(await esquema()).toEqual(deInit);
    });

    it('al repetirlo no cambia ningún contador', async () => {
      await actualizar();
      await sri.getNextSecuencial(punto, '01', Ambiente.PRUEBAS);
      await db.query(
        `DELETE FROM secuenciales WHERE ambiente = '2' AND tipo_comprobante = '04'`,
      );
      const antes = await filas();
      await actualizar();
      expect(await filas()).toEqual(antes);
      expect(await esquema()).toEqual(deInit);
    });
  });
});
