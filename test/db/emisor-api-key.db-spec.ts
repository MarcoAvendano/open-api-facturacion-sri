// Las respuestas HTTP y las filas de SQL directo llegan sin tipo
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import type { Job } from 'bullmq';
import { connectTestDatabase, type TestDatabase } from './connect';
import {
  autorizado,
  crearAppEmision,
  cuerpos,
  EMISOR,
  RUC,
  sembrarEmisor,
  type AppEmision,
  type TipoEmitido,
} from './emision-app';

const OTRO_TENANT = '00000000-0000-0000-0000-00000000000b';
const OTRO_RUC = '1790000000001';
const sinEmisor = { emisor: undefined };
const ref = { referenciaExterna: 'ORDEN-1' };
const SIN_EMISOR =
  'La API key no tiene un emisor activo: configure uno o envíe `emisor`';
const SIN_PUNTO =
  'El emisor no tiene un punto de emisión activo en un establecimiento activo';
const VARIOS_PUNTOS =
  'El emisor tiene varios puntos de emisión activos: envíe `emisor`';

describe('factura con el emisor de la API key', () => {
  let db: TestDatabase;
  let t: AppEmision;

  const secuencial = async () =>
    (
      await db.query(
        'SELECT coalesce(sum(ultimo_secuencial), 0)::int AS n FROM secuenciales',
      )
    ).rows[0].n as number;
  const comprobantes = async () =>
    (await db.query('SELECT emisor_id, clave_acceso FROM comprobantes')).rows;
  const envios = () => t.sri.enviarYAutorizar.mock.calls.length;
  const xmlFirmado = () =>
    t.firma.signXmlForEmisor.mock.calls.at(-1)![0] as string;
  const nadaEmitido = async () => {
    expect(envios()).toBe(0);
    expect(await secuencial()).toBe(0);
    expect(await comprobantes()).toEqual([]);
    expect((await db.query('SELECT 1 FROM referencias_externas')).rows).toEqual(
      [],
    );
  };
  /** Otro tenant con su emisor y su punto: nunca debe usarse. */
  const sembrarAjeno = () =>
    db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${OTRO_TENANT}', 'B');
       INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz)
         VALUES ('00000000-0000-0000-0000-000000000012', '${OTRO_TENANT}', '${OTRO_RUC}', 'Ajeno', 'G');
       INSERT INTO establecimientos (id, emisor_id, codigo, direccion)
         VALUES ('00000000-0000-0000-0000-000000000022', '00000000-0000-0000-0000-000000000012', '009', 'G');
       INSERT INTO puntos_emision (establecimiento_id, codigo)
         VALUES ('00000000-0000-0000-0000-000000000022', '009');`,
    );
  const otroPunto = (estado = 'ACTIVO') =>
    db.query(
      `INSERT INTO puntos_emision (establecimiento_id, codigo, estado)
       VALUES ('00000000-0000-0000-0000-000000000021', '002', '${estado}')`,
    );

  beforeAll(async () => {
    db = await connectTestDatabase();
    t = await crearAppEmision(db);
  });

  afterAll(() => t.app.close());

  beforeEach(async () => {
    await sembrarEmisor(db);
    t.sri.enviarYAutorizar.mockReset().mockImplementation(autorizado);
    t.firma.signXmlForEmisor.mockReset().mockResolvedValue('<f/>');
    t.cola.add.mockReset().mockResolvedValue({ id: 'job-1' });
    delete t.entorno.SRI_EMISION_ASYNC;
  });

  it('completa todos los datos del emisor, establecimiento y punto', async () => {
    await db.query(
      `UPDATE emisores SET razon_social = 'Mi Empresa', nombre_comercial = 'Mi Marca',
         direccion_matriz = 'Matriz 1', obligado_contabilidad = true,
         contribuyente_especial = '5368', agente_retencion = '1',
         contribuyente_rimpe = true WHERE id = '${EMISOR}';
       UPDATE establecimientos SET direccion = 'Sucursal 9';`,
    );
    await sembrarAjeno();

    const res = await t.emitir('factura', sinEmisor, '2').expect(201);

    expect(res.body).toMatchObject({ success: true, estado: 'AUTORIZADO' });
    for (const parte of [
      `<ruc>${RUC}</ruc>`,
      '<razonSocial>Mi Empresa</razonSocial>',
      '<nombreComercial>Mi Marca</nombreComercial>',
      '<dirMatriz>Matriz 1</dirMatriz>',
      '<dirEstablecimiento>Sucursal 9</dirEstablecimiento>',
      '<estab>001</estab>',
      '<ptoEmi>001</ptoEmi>',
      '<obligadoContabilidad>SI</obligadoContabilidad>',
      '<contribuyenteEspecial>5368</contribuyenteEspecial>',
      '<agenteRetencion>1</agenteRetencion>',
      '<contribuyenteRimpe>CONTRIBUYENTE RÉGIMEN RIMPE</contribuyenteRimpe>',
    ]) {
      expect(xmlFirmado()).toContain(parte);
    }
    expect(await comprobantes()).toEqual([
      { emisor_id: EMISOR, clave_acceso: res.body.claveAcceso },
    ]);
  });

  it('solo cuenta los puntos activos de establecimientos activos', async () => {
    await otroPunto('INACTIVO');
    await db.query(
      `INSERT INTO establecimientos (id, emisor_id, codigo, direccion, estado)
         VALUES ('00000000-0000-0000-0000-000000000023', '${EMISOR}', '003', 'X', 'INACTIVO');
       INSERT INTO puntos_emision (establecimiento_id, codigo)
         VALUES ('00000000-0000-0000-0000-000000000023', '001');`,
    );
    await t.emitir('factura', sinEmisor, '2').expect(201);
    expect(xmlFirmado()).toContain('<estab>001</estab>');
    expect(xmlFirmado()).toContain('<ptoEmi>001</ptoEmi>');
  });

  it.each([
    [
      'sin emisor en el tenant (aunque otro lo tenga)',
      `DELETE FROM emisores`,
      SIN_EMISOR,
    ],
    [
      'con el emisor inactivo',
      `UPDATE emisores SET estado = 'INACTIVO'`,
      SIN_EMISOR,
    ],
    [
      'sin punto activo',
      `UPDATE puntos_emision SET estado = 'INACTIVO'`,
      SIN_PUNTO,
    ],
    [
      'con el establecimiento inactivo',
      `UPDATE establecimientos SET estado = 'INACTIVO'`,
      SIN_PUNTO,
    ],
  ])('422 %s, sin emitir nada', async (_, sql, mensaje) => {
    await db.query(sql);
    await sembrarAjeno();
    const res = await t
      .emitir('factura', { ...sinEmisor, ...ref }, '2')
      .expect(422);
    expect(res.body.error).toBe(mensaje);
    await nadaEmitido();
  });

  it('422 con varios puntos: pide enviar emisor; enviándolo emite', async () => {
    await otroPunto();
    const res = await t.emitir('factura', sinEmisor, '2').expect(422);
    expect(res.body.error).toBe(VARIOS_PUNTOS);
    await nadaEmitido();
    await t.emitir('factura', {}, '2').expect(201);
  });

  it('con JWT omitir emisor es un 400 de validación', async () => {
    const res = await t.emitir('factura', sinEmisor).expect(400);
    expect(res.body.error).toEqual(['emisor es obligatorio']);
    await nadaEmitido();
  });

  it.each(Object.keys(cuerpos).filter((c) => c !== 'factura') as TipoEmitido[])(
    '%s sigue exigiendo emisor con API key',
    async (tipo) => {
      const res = await t.emitir(tipo, sinEmisor, '2').expect(400);
      expect(res.body.error).toEqual(['emisor es obligatorio']);
      await nadaEmitido();
    },
  );

  it('la vista previa sigue exigiendo emisor', async () => {
    const res = await t.http
      .post('/sri/preview/factura')
      .set('X-API-Key', 'sk-2')
      .send({ ...cuerpos.factura, emisor: undefined, secuencial: '1' })
      .expect(400);
    expect(res.body.error).toEqual(['emisor es obligatorio']);
  });

  it('emisor null sigue siendo un error de validación', async () => {
    await t.emitir('factura', { emisor: null }, '2').expect(400);
    await nadaEmitido();
  });

  it('el ambiente sigue siendo el de la key', async () => {
    await t.emitir('factura', sinEmisor, '1').expect(403);
    await nadaEmitido();
  });

  it('repetida es la misma emisión aunque se editen los datos del emisor', async () => {
    const body = { ...sinEmisor, ...ref };
    const uno = await t.emitir('factura', body, '2').expect(201);
    await db.query(
      `UPDATE emisores SET razon_social = 'Otro nombre', direccion_matriz = 'Otra';
       UPDATE establecimientos SET direccion = 'Otra';`,
    );
    const dos = await t.emitir('factura', body, '2').expect(200);

    expect(dos.body).toMatchObject({
      claveAcceso: uno.body.claveAcceso,
      duplicado: true,
    });
    expect(envios()).toBe(1);
    expect(await secuencial()).toBe(1);

    await t
      .emitir('factura', { ...body, fechaEmision: '08/02/2026' }, '2')
      .expect(409);
    expect(envios()).toBe(1);
  });

  it('el hash sin emisor no incluye los datos completados', async () => {
    await t.emitir('factura', { ...sinEmisor, ...ref }, '2').expect(201);
    // Enviar el emisor explícito es otro cuerpo, como hasta ahora
    await t.emitir('factura', ref, '2').expect(409);
    expect(envios()).toBe(1);
  });

  it('emisión encolada: completa el emisor y no se repite', async () => {
    t.entorno.SRI_EMISION_ASYNC = 'true';
    const body = { ...sinEmisor, ...ref };
    await t.emitir('factura', body, '2').expect(201);
    const [, datos] = t.cola.add.mock.calls[0] as [string, unknown];
    const procesado = (await t.processor.process({
      data: JSON.parse(JSON.stringify(datos)) as unknown,
      attemptsMade: 0,
      opts: { attempts: 1 },
    } as Job)) as Record<string, unknown>;

    expect(procesado.estado).toBe('AUTORIZADO');
    expect(xmlFirmado()).toContain(`<ruc>${RUC}</ruc>`);
    const dos = await t.emitir('factura', body, '2').expect(200);
    expect(dos.body.claveAcceso).toBe(procesado.claveAcceso);
    expect(t.cola.add).toHaveBeenCalledTimes(1);
    expect(envios()).toBe(1);
  });
});
