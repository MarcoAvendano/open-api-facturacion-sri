import { createCache } from 'cache-manager';
import { EmisionCacheService } from '../../src/common/cache/emision-cache.service';
import { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import type { EmisoresSelect } from '../../src/database/schema';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const tenantA = id(1);
const tenantB = id(2);
const rucA = '1000000000001';
const rucB = '2000000000001';
const rucInactivo = '3000000000001';

// Bytes que se corrompen si algo los trata como texto.
const p12 = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));
const venceEl = new Date('2031-05-06T07:08:09.123Z');
const unaFecha = expect.any(Date) as Date;

const columnasPublicas = [
  'id',
  'ruc',
  'razon_social',
  'nombre_comercial',
  'direccion_matriz',
  'obligado_contabilidad',
  'contribuyente_especial',
  'agente_retencion',
  'contribuyente_rimpe',
  'ambiente',
  'estado',
  'tenant_id',
  'tiene_certificado',
  'certificado_valido_hasta',
  'certificado_sujeto',
  'created_at',
  'updated_at',
];

describe('EmisoresRepository', () => {
  let db: TestDatabase;
  let repository: EmisoresRepository;

  const filas = async () =>
    (await db.query<EmisoresSelect>('SELECT * FROM emisores ORDER BY id')).rows;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new EmisoresRepository(
      db,
      new EmisionCacheService(createCache()),
    );
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants CASCADE');
    await db.query('TRUNCATE emisores CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES
        ('${tenantA}', 'A'), ('${tenantB}', 'B')`,
    );
    await db.query(
      `INSERT INTO emisores
        (id, tenant_id, ruc, razon_social, direccion_matriz, estado, updated_at)
       VALUES
        ('${id(1)}', '${tenantA}', '${rucA}', 'Uno', 'Quito', 'ACTIVO', '2020-01-01'),
        ('${id(2)}', '${tenantB}', '${rucB}', 'Dos', 'Quito', 'ACTIVO', '2020-01-01'),
        ('${id(3)}', '${tenantA}', '${rucInactivo}', 'Tres', 'Quito', 'INACTIVO', '2020-01-01')`,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  const conCertificado = async (emisorId: string) => {
    await db.query(
      `UPDATE emisores SET certificado_p12 = $1, certificado_password = 'plano',
         certificado_password_encrypted = 'iv:cifrado', certificado_nombre = 'firma.p12',
         certificado_valido_hasta = $2, certificado_sujeto = 'CN=X',
         certificado_updated_at = NOW()
       WHERE id = $3`,
      [p12, venceEl, emisorId],
    );
  };

  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

  it('pagina por id filtrando estado, tenant y cursor', async () => {
    const page = async (
      filters: Parameters<EmisoresRepository['findPage']>[0],
    ) => ids(await repository.findPage(filters));

    expect(await page({ limit: 10, estado: 'ACTIVO' })).toEqual([id(1), id(2)]);
    expect(await page({ limit: 1, estado: 'ACTIVO' })).toEqual([id(1)]);
    expect(await page({ limit: 10, estado: 'ACTIVO', cursor: id(1) })).toEqual([
      id(2),
    ]);
    expect(
      await page({ limit: 10, estado: 'ACTIVO', tenantId: tenantB }),
    ).toEqual([id(2)]);
    expect(await page({ limit: 10, estado: 'INACTIVO' })).toEqual([id(3)]);
  });

  it('nunca sale del tenant al paginar por tenant, ni sin tenant', async () => {
    const page = async (tenantId: string, cursor?: string) =>
      ids(
        await repository.findPageByTenant(tenantId, {
          limit: 10,
          estado: 'ACTIVO',
          cursor,
        }),
      );

    expect(await page(tenantA)).toEqual([id(1)]);
    expect(await page(tenantA, id(1))).toEqual([]);
    expect(await page(null as unknown as string)).toEqual([]);
    expect(await page(undefined as unknown as string)).toEqual([]);
    expect(ids(await repository.findActivosByTenant(tenantA))).toEqual([id(1)]);
    expect(
      await repository.findActivosByTenant(undefined as unknown as string),
    ).toEqual([]);
  });

  it('expone solo las columnas públicas, sin certificado ni contraseñas', async () => {
    await conCertificado(id(1));

    const rows = [
      await repository.findById(id(1)),
      await repository.findByRuc(rucA),
      (await repository.findPage({ limit: 1, estado: 'ACTIVO' }))[0],
      (await repository.findActivosByTenant(tenantA))[0],
    ];

    for (const row of rows) {
      expect(Object.keys(row!)).toEqual(columnasPublicas);
      expect(row!.tiene_certificado).toBe(true);
      expect(row!.certificado_valido_hasta).toEqual(venceEl);
    }
    expect((await repository.findById(id(2)))!.tiene_certificado).toBe(false);
    expect(await repository.findById(id(9))).toBeUndefined();
    expect(await repository.findByRuc('9999999999999')).toBeUndefined();
  });

  it('propaga el código de error de PostgreSQL', async () => {
    await expect(repository.findById('no-uuid')).rejects.toMatchObject({
      code: '22P02',
    });
    await expect(
      repository.create({
        tenant_id: tenantA,
        ruc: rucA,
        razon_social: 'Otro',
        direccion_matriz: 'Quito',
      }),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('crea un emisor y devuelve solo su id', async () => {
    const created = await repository.create({
      ruc: '4000000000001',
      razon_social: 'Cuatro',
      direccion_matriz: 'Quito',
      nombre_comercial: null,
      tenant_id: null,
      ambiente: '2',
    });

    expect(created).toEqual({ id: expect.any(String) as string });
    expect(await repository.findById(created.id)).toMatchObject({
      nombre_comercial: null,
      tenant_id: null,
      ambiente: '2',
    });
  });

  it('actualiza solo lo indicado; null se escribe y undefined no', async () => {
    await db.query(`UPDATE emisores SET nombre_comercial = 'N'`);
    const before = await filas();

    await repository.update(id(1), {
      nombre_comercial: null,
      razon_social: undefined,
    });
    const after = await filas();

    expect(after).toEqual([
      { ...before[0], nombre_comercial: null, updated_at: unaFecha },
      before[1],
      before[2],
    ]);
    expect(after[0].updated_at!.getTime()).toBeGreaterThan(
      before[0].updated_at!.getTime(),
    );
  });

  it('guarda el P12 byte a byte y anula la contraseña en texto plano', async () => {
    await db.query(`UPDATE emisores SET certificado_password = 'plano'`);
    const before = await filas();

    await repository.saveCertificado(id(1), {
      certificado_p12: p12,
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: 'CN=X',
    });
    const after = await filas();

    expect(Buffer.compare(after[0].certificado_p12!, p12)).toBe(0);
    expect(after[0]).toEqual({
      ...before[0],
      certificado_p12: p12,
      certificado_password: null,
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: 'CN=X',
      certificado_updated_at: unaFecha,
      updated_at: unaFecha,
    });
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it('limpia por id dejando el nombre del archivo', async () => {
    await conCertificado(id(1));
    await conCertificado(id(2));
    const before = await filas();

    await repository.clearCertificado(id(1));
    const after = await filas();

    expect(after[0]).toEqual({
      ...before[0],
      certificado_p12: null,
      certificado_password: null,
      certificado_password_encrypted: null,
      certificado_valido_hasta: null,
      certificado_sujeto: null,
      certificado_updated_at: null,
      updated_at: unaFecha,
    });
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it('limpia por nombre de archivo y devuelve id y ruc', async () => {
    await conCertificado(id(1));
    const before = await filas();

    expect(
      await repository.clearCertificadoByNombre('otro.p12', 'todos'),
    ).toEqual([]);
    expect(
      await repository.clearCertificadoByNombre('firma.p12', 'todos'),
    ).toEqual([{ id: id(1), ruc: rucA, tenant_id: tenantA }]);
    const after = await filas();

    expect(after[0]).toEqual({
      ...before[0],
      certificado_p12: null,
      certificado_password: null,
      certificado_password_encrypted: null,
      certificado_valido_hasta: null,
      certificado_sujeto: null,
      certificado_nombre: null,
      certificado_updated_at: null,
      updated_at: unaFecha,
    });
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it('limpia por nombre solo los emisores del tenant indicado', async () => {
    await conCertificado(id(1));
    await conCertificado(id(2));
    const before = await filas();

    expect(
      await repository.clearCertificadoByNombre('firma.p12', {
        tenantId: null,
      }),
    ).toEqual([]);
    expect(await filas()).toEqual(before);
    expect(
      await repository.clearCertificadoByNombre('firma.p12', {
        tenantId: tenantA,
      }),
    ).toEqual([{ id: id(1), ruc: rucA, tenant_id: tenantA }]);
    const after = await filas();

    expect(after[0].certificado_nombre).toBeNull();
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it('busca por nombre de certificado dentro del alcance pedido', async () => {
    await conCertificado(id(2));
    const resumen = {
      ruc: rucB,
      razon_social: 'Dos',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: 'CN=X',
    };
    const referenciado = (
      nombre: string,
      alcance: Parameters<EmisoresRepository['isCertificadoReferenciado']>[1],
    ) => repository.isCertificadoReferenciado(nombre, alcance);

    expect(
      await repository.findResumenByCertificado('firma.p12', 'todos'),
    ).toEqual(resumen);
    expect(
      await repository.findResumenByCertificado('firma.p12', {
        tenantId: tenantB,
      }),
    ).toEqual(resumen);
    expect(
      await repository.findResumenByCertificado('firma.p12', {
        tenantId: tenantA,
      }),
    ).toBeUndefined();
    expect(await referenciado('firma.p12', 'todos')).toBe(true);
    expect(await referenciado('firma.p12', { tenantId: tenantB })).toBe(true);
    expect(await referenciado('firma.p12', { tenantId: tenantA })).toBe(false);
    expect(await referenciado('firma.p12', { tenantId: null })).toBe(false);
    expect(await referenciado('otro.p12', 'todos')).toBe(false);
  });

  it('lista los nombres de certificado de un tenant, en cualquier estado', async () => {
    await conCertificado(id(1));
    await db.query(
      `UPDATE emisores SET certificado_nombre = 'viejo.p12' WHERE id = '${id(3)}'`,
    );

    expect(
      (await repository.findCertificadoNombresByTenant(tenantA)).sort(),
    ).toEqual(['firma.p12', 'viejo.p12']);
    expect(await repository.findCertificadoNombresByTenant(tenantB)).toEqual(
      [],
    );
  });

  it('con el mismo RUC en dos tenants entrega y vincula solo la fila propia', async () => {
    await db.query(`UPDATE emisores SET ruc = '${rucA}' WHERE id = '${id(2)}'`);
    const before = await filas();

    expect((await repository.findByRucAndTenant(rucA, tenantA))!.id).toBe(
      id(1),
    );
    expect(await repository.findByRucAndTenant(rucA, id(9))).toBeUndefined();

    await repository.linkCertificado(id(1), {
      certificado_nombre: 'firma.p12',
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: 'CN=X',
      certificado_p12: p12,
    });
    const after = await filas();

    expect(after[0]).toEqual({
      ...before[0],
      certificado_nombre: 'firma.p12',
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: 'CN=X',
      certificado_p12: p12,
      certificado_updated_at: unaFecha,
    });
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it('vincula un certificado por RUC sin tocar updated_at ni el texto plano', async () => {
    await db.query(`UPDATE emisores SET certificado_password = 'plano'`);
    const before = await filas();

    await repository.linkCertificadoByRuc(rucA, {
      certificado_nombre: 'firma.p12',
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: '',
      certificado_p12: p12,
    });
    const after = await filas();

    expect(after[0]).toEqual({
      ...before[0],
      certificado_nombre: 'firma.p12',
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: '',
      certificado_p12: p12,
      certificado_updated_at: unaFecha,
    });
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it('al vincular devuelve los certificados reemplazados', async () => {
    await db.query(
      `UPDATE emisores SET ruc = '${rucA}', certificado_nombre = 'viejo-' || id WHERE id IN ('${id(1)}', '${id(2)}')`,
    );
    const certificado = {
      certificado_nombre: 'nuevo',
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: venceEl,
      certificado_sujeto: 'CN=X',
      certificado_p12: p12,
    };

    expect(await repository.linkCertificado(id(9), certificado)).toEqual([]);
    expect(await repository.linkCertificado(id(1), certificado)).toEqual([
      `viejo-${id(1)}`,
    ]);
    expect(
      (await repository.linkCertificadoByRuc(rucA, certificado)).sort(),
    ).toEqual(['nuevo', `viejo-${id(2)}`]);
  });

  it('vincular en simultáneo devuelve cada certificado reemplazado una sola vez', async () => {
    await db.query(`UPDATE emisores SET certificado_nombre = 'inicial'`);
    const nombres = Array.from({ length: 8 }, (_, i) => `nuevo-${i}`);
    const anteriores = await Promise.all(
      nombres.map((certificado_nombre) =>
        repository.linkCertificado(id(1), {
          certificado_nombre,
          certificado_password_encrypted: 'iv:cifrado',
          certificado_valido_hasta: venceEl,
          certificado_sujeto: 'CN=X',
          certificado_p12: p12,
        }),
      ),
    );
    const actual = (await filas())[0].certificado_nombre;

    expect([...anteriores.flat(), actual].sort()).toEqual(
      ['inicial', ...nombres].sort(),
    );
  });

  it('deja que PostgreSQL rechace una fecha de vencimiento inválida', async () => {
    const before = await filas();
    const certificado = {
      certificado_password_encrypted: 'iv:cifrado',
      certificado_valido_hasta: new Date('invalida'),
      certificado_sujeto: 'CN=X',
      certificado_p12: p12,
    };

    await expect(
      repository.saveCertificado(id(1), certificado),
    ).rejects.toMatchObject({ code: '22007' });
    await expect(
      repository.linkCertificadoByRuc(rucA, {
        ...certificado,
        certificado_nombre: 'firma.p12',
      }),
    ).rejects.toMatchObject({ code: '22007' });
    expect(await filas()).toEqual(before);
  });

  it('entrega nombre y contraseña cifrada solo de emisores activos', async () => {
    await conCertificado(id(1));
    await conCertificado(id(3));

    expect(await repository.findCertificadoActivoByRuc(rucA)).toEqual({
      certificado_nombre: 'firma.p12',
      certificado_password_encrypted: 'iv:cifrado',
      certificado_updated_at: unaFecha,
    });
    expect(
      await repository.findCertificadoActivoByRuc(rucInactivo),
    ).toBeUndefined();
  });

  it('rechaza un límite negativo en lugar de devolver todo', async () => {
    const filters = { limit: -1, estado: 'ACTIVO' };
    const rejected = { code: '2201W' };
    await expect(repository.findPage(filters)).rejects.toMatchObject(rejected);
    await expect(
      repository.findPageByTenant(
        '00000000-0000-0000-0000-000000000001',
        filters,
      ),
    ).rejects.toMatchObject(rejected);
  });

  it('un tenant vacío falla en PostgreSQL, no se ignora', async () => {
    const vacio = { code: '22P02' };
    await expect(
      repository.findPageByTenant('', { limit: 10, estado: 'ACTIVO' }),
    ).rejects.toMatchObject(vacio);
    await expect(repository.findActivosByTenant('')).rejects.toMatchObject(
      vacio,
    );
  });

  it('sin RUC no vincula ningún certificado', async () => {
    const before = await filas();
    for (const ruc of [undefined, null, '']) {
      await repository.linkCertificadoByRuc(ruc as unknown as string, {
        certificado_nombre: 'firma',
        certificado_password_encrypted: 'iv:cifrado',
        certificado_valido_hasta: venceEl,
        certificado_sujeto: 'CN=X',
        certificado_p12: p12,
      });
    }
    expect(await filas()).toEqual(before);
  });
});
