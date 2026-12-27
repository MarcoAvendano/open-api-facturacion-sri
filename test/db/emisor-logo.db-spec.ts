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
import { EmisoresController } from '../../src/modules/emisores/emisores.controller';
import { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import { EmisoresService } from '../../src/modules/emisores/emisores.service';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1);
const B = id(2);
const DE_A = id(11);
const DE_B = id(12);

const user = (tenantId: string | null, rol: UserRole): JwtPayload => ({
  sub: 'u',
  email: 'u@test.com',
  rol,
  tenantId,
});
const USERS: Record<string, JwtPayload> = {
  admin: user(A, UserRole.ADMIN),
  user: user(A, UserRole.USER),
  ajeno: user(B, UserRole.ADMIN),
  ajenoUser: user(B, UserRole.USER),
  root: user(null, UserRole.SUPERADMIN),
};

const MB = 1024 * 1024;
const rellenar = (firma: number[], largo = 64) => {
  const buffer = Buffer.alloc(largo, 1);
  Buffer.from(firma).copy(buffer);
  return buffer;
};
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];

const TIPO_INVALIDO = 'El logo debe ser una imagen PNG o JPEG';
const MUY_GRANDE = 'El logo no puede superar 1 MB';
const SIN_LOGO = 'El emisor no tiene logo';

describe('Logo del emisor', () => {
  let db: TestDatabase;
  let app: INestApplication;

  const filas = async () =>
    (
      await db.query<Record<string, unknown>>(
        'SELECT * FROM emisores ORDER BY id',
      )
    ).rows;
  const guardado = async (emisorId = DE_A) =>
    (
      await db.query<{ logo: Buffer | null; logo_tipo: string | null }>(
        'SELECT logo, logo_tipo FROM emisores WHERE id = $1',
        [emisorId],
      )
    ).rows[0];
  const http = () => request(app.getHttpServer() as App);
  const subir = (
    who: string,
    contenido: Buffer,
    opciones: { filename: string; contentType: string } = {
      filename: 'logo.png',
      contentType: 'image/png',
    },
    emisorId = DE_A,
  ) =>
    http()
      .put(`/emisores/${emisorId}/logo`)
      .set('x-user', who)
      .attach('logo', contenido, opciones);
  const bajar = (who: string, emisorId = DE_A) =>
    http().get(`/emisores/${emisorId}/logo`).set('x-user', who);
  const quitar = (who: string, emisorId = DE_A) =>
    http().delete(`/emisores/${emisorId}/logo`).set('x-user', who);
  const mensaje = (res: request.Response) =>
    (res.body as { message: string }).message;

  beforeAll(async () => {
    db = await connectTestDatabase();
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
        ('${DE_B}', '${B}', '2000000000001', 'De B', 'Quito')`,
    );
  });

  it.each([
    ['PNG', PNG, 'image/png'],
    ['JPEG', JPEG, 'image/jpeg'],
  ])('sube y devuelve un %s byte a byte', async (_n, firma, tipo) => {
    const contenido = rellenar(firma);
    // El nombre y el tipo declarados no cuentan
    const res = await subir('admin', contenido, {
      filename: 'x.txt',
      contentType: 'text/plain',
    }).expect(200);
    expect(res.body).toMatchObject({ id: DE_A, tieneLogo: true });
    expect(res.body).not.toHaveProperty('logo');
    expect(res.body).not.toHaveProperty('logoTipo');
    expect(await guardado()).toEqual({ logo: contenido, logo_tipo: tipo });

    for (const who of ['user', 'admin', 'root']) {
      const descarga = await bajar(who).buffer(true).expect(200);
      expect(descarga.body).toEqual(contenido);
      expect(descarga.headers['content-type']).toBe(tipo);
      expect(descarga.headers['x-content-type-options']).toBe('nosniff');
      expect(descarga.headers['cache-control']).toBe('private, no-store');
    }
  });

  it('reemplaza el logo anterior y su tipo', async () => {
    await subir('admin', rellenar(PNG)).expect(200);
    const nuevo = rellenar(JPEG, 80);
    await subir('root', nuevo).expect(200);
    expect(await guardado()).toEqual({ logo: nuevo, logo_tipo: 'image/jpeg' });
    expect(await guardado(DE_B)).toEqual({ logo: null, logo_tipo: null });
  });

  it('quita el logo y repetirlo no falla', async () => {
    await subir('admin', rellenar(PNG)).expect(200);
    for (let vez = 0; vez < 2; vez++) {
      const res = await quitar('admin').expect(200);
      expect(res.body).toMatchObject({ id: DE_A, tieneLogo: false });
      expect(await guardado()).toEqual({ logo: null, logo_tipo: null });
    }
    const res = await bajar('user').expect(404);
    expect(mensaje(res)).toBe(SIN_LOGO);
  });

  it('lista y detalle informan tieneLogo sin los bytes', async () => {
    const lista = async () =>
      (
        (await http().get('/emisores').set('x-user', 'root').expect(200))
          .body as { data: Record<string, unknown>[] }
      ).data;
    await subir('admin', rellenar(PNG)).expect(200);

    const datos = await lista();
    expect(datos.map((e) => [e.id, e.tieneLogo])).toEqual([
      [DE_A, true],
      [DE_B, false],
    ]);
    const detalle = await http()
      .get(`/emisores/${DE_A}`)
      .set('x-user', 'user')
      .expect(200);
    expect(detalle.body).toMatchObject({ tieneLogo: true });
    for (const emisor of [...datos, detalle.body as object]) {
      expect(Object.keys(emisor).filter((k) => /logo/i.test(k))).toEqual([
        'tieneLogo',
      ]);
    }
    const repository = app.get(EmisoresRepository);
    expect(await repository.findById(DE_A)).not.toHaveProperty('logo');
  });

  it('otro tenant no lee, sube ni quita', async () => {
    await subir('admin', rellenar(PNG)).expect(200);
    const antes = await filas();
    for (const peticion of [
      () => subir('ajeno', rellenar(JPEG)),
      () => quitar('ajeno'),
      () => bajar('ajeno'),
      () => bajar('ajenoUser'),
    ]) {
      const res = await peticion().expect(403);
      expect(mensaje(res)).toBe('No tienes acceso a este emisor');
    }
    expect(await filas()).toEqual(antes);
  });

  it('un emisor inexistente responde 404', async () => {
    await subir('root', rellenar(PNG), undefined, id(99)).expect(404);
    await quitar('root', id(99)).expect(404);
    await bajar('root', id(99)).expect(404);
  });

  it.each([
    ['un SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['texto con extensión .png', Buffer.from('no soy una imagen')],
    ['un GIF', Buffer.from('GIF89a......')],
    ['una firma PNG incompleta', Buffer.from(PNG.slice(0, 7))],
    ['un archivo vacío', Buffer.alloc(0)],
  ])('rechaza %s', async (_n, contenido) => {
    await subir('admin', rellenar(PNG)).expect(200);
    const antes = await filas();
    const res = await subir('admin', contenido).expect(400);
    expect(mensaje(res)).toBe(TIPO_INVALIDO);
    expect(await filas()).toEqual(antes);
  });

  it('acepta exactamente 1 MB y rechaza un byte más', async () => {
    const justo = rellenar(PNG, MB);
    await subir('admin', justo).expect(200);
    expect((await guardado()).logo).toHaveLength(MB);

    const antes = await filas();
    const res = await subir('admin', rellenar(JPEG, MB + 1)).expect(400);
    expect(mensaje(res)).toBe(MUY_GRANDE);
    expect(await filas()).toEqual(antes);
  });

  it('sin archivo responde 400', async () => {
    const antes = await filas();
    for (const peticion of [
      http().put(`/emisores/${DE_A}/logo`),
      http().put(`/emisores/${DE_A}/logo`).field('otro', '1'),
    ]) {
      const res = await peticion.set('x-user', 'admin').expect(400);
      expect(mensaje(res)).toBe('No se proporcionó ningún archivo');
    }
    expect(await filas()).toEqual(antes);
  });

  it('la base exige logo y logo_tipo juntos', async () => {
    for (const set of [`logo = '\\x00'`, `logo_tipo = 'image/png'`]) {
      await expect(
        db.query(`UPDATE emisores SET ${set}`),
      ).rejects.toMatchObject({ constraint: 'emisores_logo_check' });
    }
  });

  describe('database/actualizaciones/logo-emisor.sql', () => {
    const esquema = async () => ({
      columnas: (
        await db.query(
          `SELECT attname, format_type(atttypid, atttypmod) AS tipo, attnotnull
           FROM pg_attribute WHERE attrelid = 'public.emisores'::regclass
             AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
        )
      ).rows,
      constraints: (
        await db.query(
          `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
           WHERE conrelid = 'public.emisores'::regclass ORDER BY conname`,
        )
      ).rows,
    });

    it('deja emisores como init.sql y se puede repetir sin tocar filas', async () => {
      const deInit = await esquema();
      // Reconstruye el esquema anterior (el CHECK cae con las columnas)
      await db.query(
        'ALTER TABLE emisores DROP COLUMN logo, DROP COLUMN logo_tipo',
      );
      const sql = readFileSync(
        join(__dirname, '../../database/actualizaciones/logo-emisor.sql'),
        'utf8',
      );
      await db.query(sql);
      expect(await esquema()).toEqual(deInit);
      await db.query(
        `UPDATE emisores SET logo = '\\x01', logo_tipo = 'image/png' WHERE id = $1`,
        [DE_A],
      );
      const antes = await filas();
      await db.query(sql);
      expect(await esquema()).toEqual(deInit);
      expect(await filas()).toEqual(antes);
    });
  });
});
