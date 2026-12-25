// Las respuestas HTTP y las filas de SQL directo llegan sin tipo
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { connectTestDatabase, type TestDatabase } from './connect';
import {
  conEstado,
  crearAppEmision,
  sembrarEmisor,
  type AppEmision,
} from './emision-app';

const FECHA = '2026-02-07T10:00:00-05:00';

describe('POST /sri/comprobantes/:claveAcceso/sincronizar', () => {
  let db: TestDatabase;
  let t: AppEmision;
  let clave: string;

  const fila = async () =>
    (
      await db.query(
        `SELECT c.estado, c.estado_sri, c.fecha_autorizacion, c.numero_autorizacion,
                c.updated_at, x.xml_autorizado_path
         FROM comprobantes c LEFT JOIN comprobante_xmls x ON x.comprobante_id = c.id`,
      )
    ).rows[0];
  const delSri = (auth?: object) =>
    t.sri.autorizarComprobante.mockResolvedValue(
      auth
        ? { autorizaciones: { autorizacion: auth } }
        : { numeroComprobantes: '0' },
    );
  const sincronizar = (key = '2', c = clave) =>
    t.http
      .post(`/sri/comprobantes/${c}/sincronizar`)
      .set('X-API-Key', `sk-${key}`);

  beforeAll(async () => {
    db = await connectTestDatabase();
    t = await crearAppEmision(db);
  });

  afterAll(() => t.app.close());

  beforeEach(async () => {
    await sembrarEmisor(db);
    t.sri.enviarYAutorizar
      .mockReset()
      .mockImplementation(conEstado('EN PROCESO'));
    t.sri.autorizarComprobante.mockReset();
    const res = await t.emitir('factura', {}, '2').expect(201);
    clave = res.body.claveAcceso;
    t.sri.enviarYAutorizar.mockClear();
  });

  it('guarda la autorización sin reenviar el XML', async () => {
    delSri({
      estado: 'AUTORIZADO',
      fechaAutorizacion: FECHA,
      numeroAutorizacion: clave,
      comprobante: '<autorizado/>',
    });
    const res = await sincronizar().expect(200);

    expect(res.body).toEqual({
      claveAcceso: clave,
      estado: 'AUTORIZADO',
      estadoAnterior: 'EN PROCESO',
      estadoSri: 'AUTORIZADO',
      actualizado: true,
      fechaAutorizacion: new Date(FECHA).toISOString(),
      numeroAutorizacion: clave,
      mensaje: 'Comprobante actualizado a AUTORIZADO',
    });
    expect(await fila()).toMatchObject({
      estado: 'AUTORIZADO',
      estado_sri: 'AUTORIZADO',
      fecha_autorizacion: new Date(FECHA),
      xml_autorizado_path: 'a.xml',
    });
    expect(t.sri.enviarYAutorizar).not.toHaveBeenCalled();
  });

  it('guarda el NO AUTORIZADO con los mensajes del SRI', async () => {
    delSri({
      estado: 'NO AUTORIZADO',
      mensajes: {
        mensaje: { identificador: '45', mensaje: 'x', tipo: 'ERROR' },
      },
    });
    const res = await sincronizar().expect(200);

    expect(res.body).toMatchObject({
      estado: 'NO AUTORIZADO',
      actualizado: true,
      errores: ['[ERROR] 45: x'],
    });
    expect((await fila()).estado).toBe('NO AUTORIZADO');
  });

  it('si el SRI no tiene el comprobante no cambia nada y lo dice', async () => {
    delSri();
    const antes = await fila();
    const res = await sincronizar().expect(200);

    expect(res.body).toEqual({
      claveAcceso: clave,
      estado: 'EN PROCESO',
      estadoAnterior: 'EN PROCESO',
      estadoSri: 'NO EXISTE',
      actualizado: false,
      mensaje: 'El SRI no tiene este comprobante; no se cambió nada',
    });
    expect(await fila()).toEqual(antes);
    expect(t.sri.enviarYAutorizar).not.toHaveBeenCalled();
  });

  it('en procesamiento en el SRI no cambia nada', async () => {
    delSri({ estado: 'EN PROCESO' });
    const antes = await fila();
    const res = await sincronizar().expect(200);
    expect(res.body).toMatchObject({
      estadoSri: 'EN PROCESO',
      actualizado: false,
    });
    expect(await fila()).toEqual(antes);
  });

  it('un AUTORIZADO se devuelve sin consultar al SRI ni cambiarlo', async () => {
    await db.query(
      `UPDATE comprobantes SET estado = 'AUTORIZADO', fecha_autorizacion = '${FECHA}'`,
    );
    const antes = await fila();
    const res = await sincronizar().expect(200);

    expect(res.body).toMatchObject({
      estado: 'AUTORIZADO',
      estadoAnterior: 'AUTORIZADO',
      actualizado: false,
      fechaAutorizacion: new Date(FECHA).toISOString(),
      mensaje: 'El comprobante ya está AUTORIZADO',
    });
    expect(res.body).not.toHaveProperty('estadoSri');
    expect(t.sri.autorizarComprobante).not.toHaveBeenCalled();
    expect(await fila()).toEqual(antes);
  });

  it('también con JWT', async () => {
    delSri();
    await t.http
      .post(`/sri/comprobantes/${clave}/sincronizar`)
      .set('Authorization', t.admin)
      .expect(200);
  });

  it('403 con la key de otro ambiente, sin consultar al SRI', async () => {
    await sincronizar('1').expect(403);
    expect(t.sri.autorizarComprobante).not.toHaveBeenCalled();
  });

  it('404 si el comprobante no existe', async () => {
    const otra = `${clave.slice(0, 30)}999999999${clave.slice(39)}`;
    await sincronizar('2', otra).expect(404);
    expect(t.sri.autorizarComprobante).not.toHaveBeenCalled();
  });

  it('si la consulta al SRI falla responde 500 y no cambia nada', async () => {
    t.sri.autorizarComprobante.mockRejectedValue(new Error('timeout'));
    const antes = await fila();
    await sincronizar().expect(500);
    expect(await fila()).toEqual(antes);
  });
});
