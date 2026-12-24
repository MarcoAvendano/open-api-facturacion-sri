// Las respuestas HTTP y las filas de SQL directo llegan sin tipo
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { readFileSync } from 'fs';
import { join } from 'path';
import type { Job } from 'bullmq';
import { connectTestDatabase, type TestDatabase } from './connect';
import {
  autorizado,
  conEstado,
  crearAppEmision,
  cuerpos,
  sembrarEmisor,
  type AppEmision,
  type TipoEmitido,
} from './emision-app';

const OTROS_DATOS = 'La referencia externa ya se usó con otros datos';
const EN_CURSO =
  'La emisión con esta referencia está en curso o su resultado es incierto';
const TIPOS = Object.keys(cuerpos) as TipoEmitido[];
const ref = { referenciaExterna: 'ORDEN-1' };

describe('referencia externa', () => {
  let db: TestDatabase;
  let t: AppEmision;

  const comprobantes = async () =>
    (
      await db.query(
        `SELECT clave_acceso, estado, id_referencia_externa AS ref
         FROM comprobantes ORDER BY created_at`,
      )
    ).rows;
  const secuencial = async () =>
    (
      await db.query(
        'SELECT sum(ultimo_secuencial)::int AS n FROM secuenciales',
      )
    ).rows[0].n as number | null;
  const reservas = async () =>
    (await db.query('SELECT clave_acceso FROM referencias_externas')).rows;
  const envios = () => t.sri.enviarYAutorizar.mock.calls.length;
  const envejecer = (horas = 1) =>
    db.query(
      `UPDATE referencias_externas SET updated_at = now() - make_interval(hours => ${horas})`,
    );
  /** Ejecuta en el worker el último trabajo encolado (o el indicado). */
  const procesar = (llamada = -1, attemptsMade = 0, attempts = 1) => {
    const [, datos] = t.cola.add.mock.calls.at(llamada) as [string, unknown];
    return t.processor.process({
      data: JSON.parse(JSON.stringify(datos)) as unknown,
      attemptsMade,
      opts: { attempts },
    } as Job) as Promise<Record<string, unknown>>;
  };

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

  describe.each(TIPOS)('%s', (tipo) => {
    it.each([undefined, '2' as const])(
      'repetida devuelve el mismo comprobante sin usar secuencial ni SRI (key %s)',
      async (key) => {
        const uno = await t.emitir(tipo, ref, key).expect(201);
        const dos = await t
          .emitir(tipo, { referenciaExterna: '  ORDEN-1 ' }, key)
          .expect(200);
        expect(dos.body).toMatchObject({
          success: true,
          duplicado: true,
          estado: 'AUTORIZADO',
          claveAcceso: uno.body.claveAcceso,
          numeroAutorizacion: uno.body.claveAcceso,
        });
        expect(envios()).toBe(1);
        expect(await secuencial()).toBe(1);
        expect(await comprobantes()).toMatchObject([{ ref: 'ORDEN-1' }]);
      },
    );
  });

  it('409 con otros datos, sin emitir', async () => {
    await t.emitir('factura', ref).expect(201);
    const res = await t
      .emitir('factura', { ...ref, fechaEmision: '08/02/2026' })
      .expect(409);
    expect(res.body).toEqual({ success: false, error: OTROS_DATOS });
    expect(envios()).toBe(1);
    expect(await secuencial()).toBe(1);
  });

  it('es única por emisor, ambiente y tipo', async () => {
    await t.emitir('factura', ref).expect(201);
    await t.emitir('nota-credito', ref).expect(201);
    await t.emitir('factura', { ...ref, ambiente: '1' }).expect(201);
    await t.emitir('factura', { referenciaExterna: 'ORDEN-2' }).expect(201);
    expect(envios()).toBe(4);
  });

  it('el ambiente omitido y el explícito son el mismo pedido', async () => {
    await t.emitir('factura', ref, '2').expect(201);
    await t.emitir('factura', { ...ref, ambiente: undefined }, '2').expect(200);
  });

  it('sin el campo todo sigue igual: cada petición emite', async () => {
    for (let i = 0; i < 2; i++) {
      const res = await t.emitir('factura').expect(201);
      expect(res.body).not.toHaveProperty('duplicado');
    }
    expect(envios()).toBe(2);
    expect(await reservas()).toEqual([]);
    expect(await comprobantes()).toMatchObject([{ ref: null }, { ref: null }]);
  });

  it.each([' ', 'x'.repeat(101), 7])('rechaza %j', async (referencia) => {
    await t.emitir('factura', { referenciaExterna: referencia }).expect(400);
    expect(envios()).toBe(0);
  });

  it('peticiones simultáneas idénticas emiten una sola vez', async () => {
    const res = await Promise.all(
      [1, 2, 3, 4, 5].map(() => t.emitir('factura', ref)),
    );
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of res.filter((r) => r.status !== 201)) {
      expect([200, 409]).toContain(r.status);
    }
    expect(envios()).toBe(1);
    expect(await secuencial()).toBe(1);
    expect(await comprobantes()).toHaveLength(1);
  });

  it('en curso responde 409 con la clave de acceso', async () => {
    let terminar!: () => void;
    let claveEnviada = '';
    const enviado = new Promise<void>((resolve) => {
      t.sri.enviarYAutorizar.mockImplementationOnce((xml, clave) => {
        claveEnviada = clave;
        resolve();
        return new Promise((r) => {
          terminar = () => void autorizado(xml, clave).then(r);
        });
      });
    });
    const primera = t.emitir('factura', ref).then((r) => r);
    await enviado;
    const res = await t.emitir('factura', ref).expect(409);
    expect(res.body).toEqual({
      success: false,
      error: EN_CURSO,
      claveAcceso: claveEnviada,
    });
    await envejecer();
    await t.emitir('factura', ref).expect(409);
    terminar();
    expect((await primera).status).toBe(201);
    expect(envios()).toBe(1);
  });

  it.each([
    'factura',
    'nota-credito',
    'nota-debito',
    'retencion',
    'guia-remision',
  ] as const)(
    'sin respuesta del SRI, %s queda PENDIENTE y el reintento lo devuelve',
    async (tipo) => {
      t.sri.enviarYAutorizar.mockRejectedValue(new Error('timeout'));
      await t.emitir(tipo, ref).expect(500);
      const { rows } = await db.query(
        'SELECT estado, id_referencia_externa, clave_acceso FROM comprobantes',
      );
      expect(rows).toEqual([
        {
          estado: 'PENDIENTE',
          id_referencia_externa: ref.referenciaExterna,
          clave_acceso: expect.stringMatching(/^\d{49}$/) as string,
        },
      ]);
      const res = await t.emitir(tipo, ref).expect(200);
      expect(res.body).toMatchObject({
        duplicado: true,
        success: false,
        estado: 'PENDIENTE',
      });
      expect(envios()).toBe(1);
    },
  );

  it('sin respuesta del SRI y sin documento nunca se vuelve a emitir', async () => {
    t.sri.enviarYAutorizar.mockRejectedValue(new Error('timeout'));
    await t.emitir('nota-credito', ref).expect(500);
    // Como si tampoco se hubiera podido guardar
    await db.query('DELETE FROM comprobantes');
    await envejecer();
    const res = await t.emitir('nota-credito', ref).expect(409);
    expect(res.body).toMatchObject({
      error: EN_CURSO,
      claveAcceso: expect.stringMatching(/^\d{49}$/),
    });
    expect(envios()).toBe(1);
  });

  it('un fallo antes de contactar al SRI libera la referencia', async () => {
    t.firma.signXmlForEmisor.mockRejectedValueOnce(new Error('firma'));
    await t.emitir('factura', ref).expect(500);
    expect(await reservas()).toEqual([]);
    await t.emitir('factura', ref).expect(201);
    expect(envios()).toBe(1);
  });

  it('una reserva abandonada antes de enviar se retoma a los minutos', async () => {
    await t.emitir('factura', ref).expect(201);
    await db.query(
      'DELETE FROM comprobantes; UPDATE referencias_externas SET clave_acceso = NULL',
    );
    const res = await t.emitir('factura', ref).expect(409);
    expect(res.body).toEqual({ success: false, error: EN_CURSO });
    await envejecer();
    const estados = (
      await Promise.all([1, 2].map(() => t.emitir('factura', ref)))
    ).map((r) => r.status);
    expect(estados).toContain(201);
    expect(envios()).toBe(2);
  });

  it.each(['DEVUELTA', 'NO AUTORIZADO', 'RECHAZADO', 'ANULADO'])(
    'tras %s se puede reutilizar, una sola vez',
    async (estado) => {
      t.sri.enviarYAutorizar.mockImplementationOnce(conEstado('DEVUELTA'));
      await t.emitir('factura', ref).expect(201);
      await db.query('UPDATE comprobantes SET estado = $1', [estado]);
      const res = await Promise.all(
        [1, 2, 3].map(() =>
          t.emitir('factura', { ...ref, fechaEmision: '08/02/2026' }),
        ),
      );
      expect(res.filter((r) => r.status === 201)).toHaveLength(1);
      expect(envios()).toBe(2);
    },
  );

  it('si la reutilización falla antes de enviar, vuelve a quedar libre', async () => {
    t.sri.enviarYAutorizar.mockImplementationOnce(conEstado('DEVUELTA'));
    const uno = await t.emitir('factura', ref).expect(201);
    t.firma.signXmlForEmisor.mockRejectedValueOnce(new Error('firma'));
    await t.emitir('factura', ref).expect(500);
    expect(await reservas()).toEqual([{ clave_acceso: uno.body.claveAcceso }]);
    await t.emitir('factura', ref).expect(201);
  });

  it('no reenvía un comprobante cuya referencia ya se reutilizó', async () => {
    t.sri.enviarYAutorizar.mockImplementationOnce(conEstado('DEVUELTA'));
    const uno = await t.emitir('factura', ref).expect(201);
    await t.emitir('factura', ref).expect(201);
    await t.http
      .post(`/sri/comprobantes/${uno.body.claveAcceso}/reintentar`)
      .set('Authorization', t.admin)
      .expect(400);
    expect(envios()).toBe(2);
  });

  it('mientras se reenvía un DEVUELTA la referencia no se reutiliza', async () => {
    t.sri.enviarYAutorizar.mockImplementationOnce(conEstado('DEVUELTA'));
    const uno = await t.emitir('factura', ref).expect(201);
    const clave = uno.body.claveAcceso as string;
    t.sri.enviarYAutorizar.mockRejectedValueOnce(new Error('timeout'));
    await expect(t.service.reintentarComprobante(clave)).rejects.toThrow(
      'timeout',
    );
    const res = await t.emitir('factura', ref).expect(200);
    expect(res.body).toMatchObject({
      duplicado: true,
      estado: 'PENDIENTE',
      success: false,
    });
    expect(envios()).toBe(2);
  });

  it('el listado y el detalle la exponen', async () => {
    const uno = await t.emitir('factura', ref).expect(201);
    for (const url of [
      '/sri/comprobantes',
      `/sri/comprobantes/${uno.body.claveAcceso}`,
    ]) {
      const { body } = await t.http
        .get(url)
        .set('Authorization', t.admin)
        .expect(200);
      expect((body.data?.[0] ?? body).referenciaExterna).toBe('ORDEN-1');
    }
  });

  describe('emisión encolada', () => {
    beforeEach(() => {
      t.entorno.SRI_EMISION_ASYNC = 'true';
    });

    it('reserva al encolar: no encola dos veces y luego devuelve el emitido', async () => {
      await t.emitir('factura', ref).expect(201);
      const enCola = await t.emitir('factura', ref).expect(409);
      expect(enCola.body.error).toBe(EN_CURSO);
      await t
        .emitir('factura', { ...ref, fechaEmision: '08/02/2026' })
        .expect(409);
      expect(t.cola.add).toHaveBeenCalledTimes(1);
      expect(envios()).toBe(0);
      await procesar();
      const res = await t.emitir('factura', ref).expect(200);
      expect(res.body.duplicado).toBe(true);
      expect(t.cola.add).toHaveBeenCalledTimes(1);
      expect(await comprobantes()).toMatchObject([{ ref: 'ORDEN-1' }]);
    });

    it('el reintento del trabajo tras fallar antes de enviar no choca consigo mismo', async () => {
      await t.emitir('factura', ref).expect(201);
      t.firma.signXmlForEmisor.mockRejectedValueOnce(new Error('firma'));
      await expect(procesar(-1, 0, 3)).rejects.toThrow('firma');
      await t.emitir('factura', ref).expect(409);
      await expect(procesar(-1, 1, 3)).resolves.toMatchObject({
        success: true,
      });
      expect(envios()).toBe(1);
    });

    it('agotados los intentos sin enviar, la referencia queda libre', async () => {
      await t.emitir('factura', ref).expect(201);
      t.firma.signXmlForEmisor.mockRejectedValueOnce(new Error('firma'));
      await expect(procesar(-1, 2, 3)).rejects.toThrow('firma');
      expect(await reservas()).toEqual([]);
    });

    it('el reintento tras un timeout del SRI no vuelve a emitir', async () => {
      await t.emitir('factura', ref).expect(201);
      t.sri.enviarYAutorizar.mockRejectedValueOnce(new Error('timeout'));
      await expect(procesar(-1, 0, 3)).rejects.toThrow('timeout');
      await expect(procesar(-1, 1, 3)).resolves.toMatchObject({
        duplicado: true,
        estado: 'PENDIENTE',
      });
      expect(envios()).toBe(1);
      expect(await secuencial()).toBe(1);

      await t.emitir('nota-credito', ref).expect(201);
      t.sri.enviarYAutorizar.mockRejectedValueOnce(new Error('timeout'));
      await expect(procesar(-1, 0, 3)).rejects.toThrow('timeout');
      await expect(procesar(-1, 1, 3)).resolves.toMatchObject({
        duplicado: true,
        estado: 'PENDIENTE',
      });
      expect(envios()).toBe(2);
    });

    it('un trabajo que sigue en cola no se da por abandonado', async () => {
      await t.emitir('factura', ref).expect(201);
      await envejecer();
      await t.emitir('factura', ref).expect(409);
      const otros = { ...ref, fechaEmision: '08/02/2026' };
      const res = await t.emitir('factura', otros).expect(409);
      expect(res.body.error).toBe(OTROS_DATOS);
      await procesar();
      expect(envios()).toBe(1);
    });

    it('un trabajo atrasado y su relevo envían una sola vez', async () => {
      await t.emitir('factura', ref).expect(201);
      await envejecer(48);
      await t.emitir('factura', ref).expect(201);
      await procesar(0);
      await expect(procesar(1)).resolves.toMatchObject({ duplicado: true });
      expect(envios()).toBe(1);
    });

    it('un trabajo reemplazado por otros datos no envía', async () => {
      await t.emitir('factura', ref).expect(201);
      await envejecer(48);
      await t
        .emitir('factura', { ...ref, fechaEmision: '08/02/2026' })
        .expect(201);
      await expect(procesar(0)).rejects.toThrow(EN_CURSO);
      await procesar(1);
      expect(envios()).toBe(1);
    });

    it('si no se puede encolar, la referencia queda libre', async () => {
      t.cola.add.mockRejectedValueOnce(new Error('redis'));
      await t.emitir('factura', ref).expect(500);
      expect(await reservas()).toEqual([]);
    });
  });

  it('la actualización crea la tabla como init.sql y se puede repetir', async () => {
    const esquema = async () => [
      (
        await db.query(
          `SELECT column_name, data_type, character_maximum_length, is_nullable, column_default
           FROM information_schema.columns WHERE table_name = 'referencias_externas' ORDER BY 1`,
        )
      ).rows,
      (
        await db.query(
          `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
           WHERE conrelid = 'public.referencias_externas'::regclass ORDER BY 1`,
        )
      ).rows,
      (
        await db.query(
          `SELECT indexdef FROM pg_indexes WHERE tablename = 'referencias_externas' ORDER BY 1`,
        )
      ).rows,
    ];
    const deInit = await esquema();
    const script = readFileSync(
      join(__dirname, '../../database/actualizaciones/referencia-externa.sql'),
      'utf8',
    );
    await db.query('DROP TABLE referencias_externas');
    await db.query(script);
    await db.query(script);
    expect(await esquema()).toEqual(deInit);

    // Sobre la primera versión de la tabla, conservando sus filas
    await db.query('ALTER TABLE referencias_externas DROP COLUMN en_cola');
    await db.query(script);
    expect(await esquema()).toEqual(deInit);
    await t.emitir('factura', ref).expect(201);
    expect(await reservas()).toHaveLength(1);
  });
});
