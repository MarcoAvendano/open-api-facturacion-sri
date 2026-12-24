// Las respuestas HTTP y las filas de SQL directo llegan sin tipo
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import type { Job } from 'bullmq';
import { ClientesRepository } from '../../src/modules/clientes/clientes.repository';
import { ProductosRepository } from '../../src/modules/productos/productos.repository';
import { connectTestDatabase, type TestDatabase } from './connect';
import {
  autorizado,
  CEDULA,
  conEstado,
  crearAppEmision,
  cuerpos,
  sembrarEmisor,
  TENANT,
  type AppEmision,
  type TipoEmitido,
} from './emision-app';

describe('vínculo automático con el catálogo', () => {
  let db: TestDatabase;
  let t: AppEmision;

  const clientes = async () =>
    (
      await db.query(
        `SELECT id, tenant_id, identificacion, razon_social, email, origen
         FROM clientes ORDER BY identificacion`,
      )
    ).rows;
  const productos = async () =>
    (
      await db.query(
        `SELECT codigo, codigo_auxiliar, nombre, precio::float AS precio,
                codigo_porcentaje_iva AS iva, origen
         FROM productos ORDER BY codigo`,
      )
    ).rows;
  /** Por comprobante: si tiene cliente y cuántas líneas tienen producto. */
  const vinculos = async () =>
    (
      await db.query(
        `SELECT c.receptor_id IS NOT NULL AS cliente,
                count(d.producto_id)::int AS productos
         FROM comprobantes c
         LEFT JOIN comprobante_detalles d ON d.comprobante_id = c.id
         GROUP BY c.id ORDER BY c.created_at`,
      )
    ).rows;
  const clienteManual = () =>
    new ClientesRepository(db).create({
      tenant_id: TENANT,
      tipo_identificacion: '05',
      identificacion: CEDULA,
      razon_social: 'Guardado',
    });
  const productoManual = () =>
    new ProductosRepository(db).create({
      tenant_id: TENANT,
      codigo: 'P-1',
      nombre: 'Guardado',
      precio: '99',
    });

  beforeAll(async () => {
    db = await connectTestDatabase();
    t = await crearAppEmision(db);
  });

  afterAll(() => t.app.close());

  beforeEach(async () => {
    await sembrarEmisor(db);
    t.sri.enviarYAutorizar.mockReset().mockImplementation(autorizado);
    delete t.entorno.SRI_EMISION_ASYNC;
  });

  it.each(['factura', 'nota-credito', 'nota-debito'] as TipoEmitido[])(
    '%s autorizada en producción crea el cliente una vez y lo vincula',
    async (tipo) => {
      await t.emitir(tipo).expect(201);
      await t.emitir(tipo).expect(201);
      expect(await clientes()).toMatchObject([
        {
          identificacion: CEDULA,
          razon_social: 'Juan Pérez',
          email: 'juan@test.com',
          origen: 'PORTAL',
        },
      ]);
      expect((await vinculos()).map((v) => v.cliente)).toEqual([true, true]);
      expect(await productos()).toEqual([]);
    },
  );

  it.each(['retencion', 'guia-remision'] as TipoEmitido[])(
    '%s no toca el catálogo',
    async (tipo) => {
      await t.emitir(tipo, {}, '2').expect(201);
      expect(await clientes()).toEqual([]);
      expect(await productos()).toEqual([]);
    },
  );

  it('consumidor final nunca es cliente', async () => {
    await t
      .emitir(
        'factura',
        {
          comprador: {
            tipoIdentificacion: '07',
            identificacion: '9999999999999',
            razonSocial: 'CONSUMIDOR FINAL',
          },
        },
        '2',
      )
      .expect(201);
    expect(await clientes()).toEqual([]);
    expect(await vinculos()).toEqual([{ cliente: false, productos: 1 }]);
  });

  it.each(['factura', 'nota-credito'] as TipoEmitido[])(
    '%s por API key crea el producto con origen API',
    async (tipo) => {
      await t.emitir(tipo, {}, '2').expect(201);
      expect(await productos()).toEqual([
        {
          codigo: 'P-1',
          codigo_auxiliar: 'AUX',
          nombre: 'Servicio',
          precio: 10,
          iva: '4',
          origen: 'API',
        },
      ]);
      expect(await clientes()).toMatchObject([{ origen: 'API' }]);
      expect(await vinculos()).toEqual([{ cliente: true, productos: 1 }]);
    },
  );

  it('una línea sin IVA deja la tarifa vacía y los códigos se recortan', async () => {
    const [linea] = cuerpos.factura.detalles;
    await t
      .emitir(
        'factura',
        {
          detalles: [
            { ...linea, codigoPrincipal: ' Z ', impuestos: [] },
            { ...linea, codigoPrincipal: 'Z', descripcion: 'Repetida' },
          ],
        },
        '2',
      )
      .expect(201);
    expect(await productos()).toMatchObject([
      { codigo: 'Z', nombre: 'Servicio', iva: null },
    ]);
    expect(await vinculos()).toEqual([{ cliente: true, productos: 2 }]);
  });

  it('en pruebas solo vincula', async () => {
    await t.emitir('factura', { ambiente: '1' }, '1').expect(201);
    expect(await clientes()).toEqual([]);
    expect(await productos()).toEqual([]);
    const cliente = await new ClientesRepository(db).create({
      tenant_id: TENANT,
      tipo_identificacion: '05',
      identificacion: CEDULA,
      razon_social: 'Guardado',
    });
    // El alta manual vincula también lo anterior
    expect(await vinculos()).toEqual([{ cliente: true, productos: 0 }]);
    await productoManual();
    expect(await vinculos()).toEqual([{ cliente: true, productos: 1 }]);
    await t.emitir('factura', { ambiente: '1' }, '1').expect(201);
    expect(await vinculos()).toEqual([
      { cliente: true, productos: 1 },
      { cliente: true, productos: 1 },
    ]);
    expect(await clientes()).toMatchObject([{ id: cliente.id }]);
  });

  it('nunca modifica el catálogo, tampoco lo inactivo', async () => {
    await clienteManual();
    await productoManual();
    await db.query(
      `UPDATE clientes SET estado = 'INACTIVO'; UPDATE productos SET estado = 'INACTIVO'`,
    );
    const todo = async () => [
      (await db.query('SELECT * FROM clientes')).rows,
      (await db.query('SELECT * FROM productos')).rows,
    ];
    const antes = await todo();
    await t.emitir('factura', {}, '2').expect(201);
    expect(await todo()).toEqual(antes);
    expect(await vinculos()).toEqual([{ cliente: true, productos: 1 }]);
  });

  it('no cruza tenants', async () => {
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('00000000-0000-0000-0000-00000000000b', 'B');
       INSERT INTO clientes (tenant_id, tipo_identificacion, identificacion, razon_social)
         VALUES ('00000000-0000-0000-0000-00000000000b', '05', '${CEDULA}', 'De B');
       INSERT INTO productos (tenant_id, codigo, nombre, precio)
         VALUES ('00000000-0000-0000-0000-00000000000b', 'P-1', 'De B', 1)`,
    );
    await t.emitir('factura', { ambiente: '1' }, '1').expect(201);
    expect(await vinculos()).toEqual([{ cliente: false, productos: 0 }]);
    await t.emitir('factura', {}, '2').expect(201);
    expect(await clientes()).toHaveLength(2);
    const { rows } = await db.query(
      `SELECT DISTINCT cl.tenant_id FROM comprobantes c
       JOIN clientes cl ON cl.id = c.receptor_id`,
    );
    expect(rows).toEqual([{ tenant_id: TENANT }]);
  });

  it.each([
    { reintentar: false, via: 'sincronización' },
    { reintentar: true, via: 'reintento' },
  ])(
    'al autorizarse después por $via crea, recordando que fue por API key',
    async ({ reintentar }) => {
      t.sri.enviarYAutorizar.mockImplementation(conEstado('EN PROCESO'));
      const res = await t.emitir('factura', {}, '2').expect(201);
      expect(await clientes()).toEqual([]);
      if (reintentar) {
        t.sri.enviarYAutorizar.mockImplementation(autorizado);
        await t.service.reintentarComprobante(res.body.claveAcceso);
      } else {
        t.sri.autorizarComprobante.mockResolvedValue({
          autorizaciones: {
            autorizacion: {
              estado: 'AUTORIZADO',
              fechaAutorizacion: '2026-02-07T10:00:00-05:00',
              numeroAutorizacion: res.body.claveAcceso,
            },
          },
        });
        await t.service.sincronizarConSri({ estados: ['EN PROCESO'] });
      }
      expect(await clientes()).toMatchObject([{ origen: 'API' }]);
      expect(await productos()).toMatchObject([{ origen: 'API' }]);
      expect(await vinculos()).toEqual([{ cliente: true, productos: 1 }]);
    },
  );

  it('la cola conserva que fue por API key', async () => {
    t.entorno.SRI_EMISION_ASYNC = 'true';
    await t.emitir('factura', {}, '2').expect(201);
    const [, datos] = t.cola.add.mock.calls.at(-1) as [string, unknown];
    await t.processor.process({
      data: JSON.parse(JSON.stringify(datos)) as unknown,
      attemptsMade: 0,
      opts: {},
    } as Job);
    expect(await productos()).toMatchObject([{ origen: 'API' }]);
  });

  it('el cuerpo no puede declararse emisión por API key', async () => {
    for (const extra of [{ porApiKey: true }, { contexto: {} }]) {
      await t.emitir('factura', extra).expect(400);
    }
    expect(t.sri.enviarYAutorizar).not.toHaveBeenCalled();
  });

  it('un fallo del catálogo no altera la emisión ni su respuesta', async () => {
    await db.query(
      `ALTER TABLE clientes ADD CONSTRAINT falla CHECK (false) NOT VALID`,
    );
    try {
      const res = await t.emitir('factura', {}, '2').expect(201);
      expect(res.body).toMatchObject({ success: true, estado: 'AUTORIZADO' });
      const { rows } = await db.query('SELECT estado FROM comprobantes');
      expect(rows).toEqual([{ estado: 'AUTORIZADO' }]);
      expect(await vinculos()).toEqual([{ cliente: false, productos: 0 }]);
      // Todo el vínculo va en una transacción: tampoco queda un producto suelto
      expect(await productos()).toEqual([]);
    } finally {
      await db.query('ALTER TABLE clientes DROP CONSTRAINT falla');
    }
  });

  it('emisiones simultáneas con el mismo cliente nuevo dejan uno', async () => {
    const res = await Promise.all(
      [1, 2, 3, 4, 5].map(() => t.emitir('factura', {}, '2')),
    );
    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(await clientes()).toHaveLength(1);
    expect(await productos()).toHaveLength(1);
    expect(await vinculos()).toEqual(
      Array(5).fill({ cliente: true, productos: 1 }),
    );
  });

  it('vincular dos veces el mismo comprobante no cambia nada', async () => {
    const res = await t.emitir('factura', {}, '2').expect(201);
    const antes = [await clientes(), await productos(), await vinculos()];
    await Promise.all(
      [1, 2].map(() => t.vinculos.vincular(res.body.claveAcceso as string)),
    );
    expect([await clientes(), await productos(), await vinculos()]).toEqual(
      antes,
    );
  });
});
