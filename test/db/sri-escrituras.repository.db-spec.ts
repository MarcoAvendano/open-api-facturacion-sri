import { ConfigService } from '@nestjs/config';
import type { Cache } from 'cache-manager';
import {
  SriRepositoryService,
  type ComprobanteNuevo,
} from '../../src/modules/sri/services/sri-repository.service';
import { Ambiente } from '../../src/modules/sri/constants';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const EMISOR = id(1);
const PUNTO = id(21);
const clave = (n: number) => String(n).padStart(49, '0');

describe('SriRepositoryService: escrituras', () => {
  let db: TestDatabase;
  let repository: SriRepositoryService;

  beforeAll(async () => {
    // Pool pequeño: una escritura que se salga de su transacción se colgaría
    db = await connectTestDatabase({
      DB_POOL_MAX: 2,
      DB_CONNECTION_TIMEOUT: 20000,
    });
    repository = new SriRepositoryService(
      db,
      { get: (_key: string, value?: unknown) => value } as ConfigService,
      {} as Cache,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE emisores CASCADE');
    await db.query(
      `INSERT INTO emisores (id, ruc, razon_social, direccion_matriz)
       VALUES ('${EMISOR}', '1790000000001', 'A', 'Quito')`,
    );
    await db.query(
      `INSERT INTO establecimientos (id, emisor_id, codigo, direccion)
       VALUES ('${id(11)}', '${EMISOR}', '001', 'Quito')`,
    );
    await db.query(
      `INSERT INTO puntos_emision (id, establecimiento_id, codigo)
       VALUES ('${PUNTO}', '${id(11)}', '001')`,
    );
  });

  const nuevo = (n = 1): ComprobanteNuevo => ({
    emisor_id: EMISOR,
    punto_emision_id: PUNTO,
    tipo_comprobante: '01',
    ambiente: '1',
    secuencial: '000000001',
    clave_acceso: clave(n),
    fecha_emision: '2026-03-01',
  });
  const filas = async <T extends object = Record<string, unknown>>(
    query: string,
  ) => (await db.query<T>(query)).rows;

  describe('getNextSecuencial', () => {
    it('empieza en 1, con nueve dígitos, y avanza de uno en uno', async () => {
      expect(
        await repository.getNextSecuencial(PUNTO, '01', Ambiente.PRUEBAS),
      ).toBe('000000001');
      expect(
        await repository.getNextSecuencial(PUNTO, '01', Ambiente.PRUEBAS),
      ).toBe('000000002');
      expect(
        await repository.getNextSecuencial(PUNTO, '04', Ambiente.PRUEBAS),
      ).toBe('000000001');
    });

    it('en concurrencia, con y sin transacción, da únicos y consecutivos', async () => {
      const dados = await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          i % 2
            ? repository.getNextSecuencial(PUNTO, '01', Ambiente.PRUEBAS)
            : repository.executeInTransaction((tx) =>
                repository.getNextSecuencial(PUNTO, '01', Ambiente.PRUEBAS, tx),
              ),
        ),
      );
      expect(dados.sort()).toEqual(
        Array.from({ length: 60 }, (_, i) => String(i + 1).padStart(9, '0')),
      );
    });

    it('no consume el número si la transacción se revierte', async () => {
      await expect(
        repository.executeInTransaction(async (tx) => {
          await repository.getNextSecuencial(PUNTO, '01', Ambiente.PRUEBAS, tx);
          throw new Error('corte');
        }),
      ).rejects.toThrow('corte');
      expect(
        await repository.getNextSecuencial(PUNTO, '01', Ambiente.PRUEBAS),
      ).toBe('000000001');
    });
  });

  describe('comprobantes', () => {
    it('guarda texto y decimales exactos y deja el valor por defecto a lo ausente', async () => {
      const row = await repository.createComprobante({
        ...nuevo(),
        importe_total: 0.1 + 0.2,
        total_sin_impuestos: 1234567.005,
        fecha_autorizacion: '2026-03-01T10:00:00-05:00',
        moneda: undefined,
        total_descuento: undefined,
      });
      expect(row).toMatchObject({
        importe_total: '0.30',
        total_sin_impuestos: '1234567.01',
        fecha_emision: new Date(2026, 2, 1),
        fecha_autorizacion: new Date('2026-03-01T15:00:00Z'),
        moneda: 'DOLAR',
        total_descuento: '0.00',
        tipo_emision: '1',
        estado: 'PENDIENTE',
        propina: null,
      });
    });

    it('una fecha inexistente falla en vez de correrse de día', async () => {
      await expect(
        repository.createComprobante({
          ...nuevo(),
          fecha_emision: '2026-02-30',
        }),
      ).rejects.toMatchObject({ code: '22008' });
    });

    it('conserva el code de un duplicado y la transacción no deja nada', async () => {
      await expect(
        repository.executeInTransaction(async (tx) => {
          await repository.createComprobante(nuevo(), tx);
          await repository.createComprobante(nuevo(), tx);
        }),
      ).rejects.toMatchObject({ code: '23505' });
      expect(await filas('SELECT id FROM comprobantes')).toEqual([]);
    });

    it('updateComprobante sin campos solo toca updated_at', async () => {
      const antes = await repository.createComprobante(nuevo());
      await db.query(`UPDATE comprobantes SET updated_at = '2000-01-01'`);

      const row = await repository.updateComprobante(antes.id, {
        estado: undefined,
      });

      expect(row).toEqual({ ...antes, updated_at: expect.any(Date) as Date });
      expect(row!.updated_at!.getFullYear()).toBeGreaterThan(2000);
    });

    it('actualiza por id y por clave; si no hay fila no inventa una', async () => {
      const row = await repository.createComprobante(nuevo());

      expect(
        await repository.updateComprobante(row.id, {
          estado: 'AUTORIZADO',
          fecha_autorizacion: '2026-03-02T00:00:00Z',
          numero_autorizacion: undefined,
        }),
      ).toMatchObject({ estado: 'AUTORIZADO', numero_autorizacion: null });
      expect(
        await repository.updateComprobanteByClaveAcceso(clave(1), {
          estado: 'ANULADO',
        }),
      ).toMatchObject({ id: row.id, estado: 'ANULADO' });
      expect(
        await repository.updateComprobante(id(999), { estado: 'ANULADO' }),
      ).toBeUndefined();
      expect(
        await repository.updateComprobanteByClaveAcceso(clave(9), {
          estado: 'ANULADO',
        }),
      ).toBeNull();
    });

    it('lockComprobanteByClaveAcceso hace esperar a la otra transacción', async () => {
      await repository.createComprobante(nuevo());
      const orden: string[] = [];
      let bloqueada!: () => void;
      const tomada = new Promise<void>((resolve) => (bloqueada = resolve));

      const primera = repository.executeInTransaction(async (tx) => {
        await repository.lockComprobanteByClaveAcceso(clave(1), tx);
        bloqueada();
        await new Promise((resolve) => setTimeout(resolve, 100));
        await repository.updateComprobanteByClaveAcceso(
          clave(1),
          { estado: 'ANULADO' },
          tx,
        );
        orden.push('primera');
      });
      await tomada;
      const segunda = await repository.executeInTransaction(async (tx) => {
        const row = await repository.lockComprobanteByClaveAcceso(clave(1), tx);
        orden.push('segunda');
        return row;
      });
      await primera;

      expect(orden).toEqual(['primera', 'segunda']);
      expect(segunda?.estado).toBe('ANULADO');
    });
  });

  describe('filas del comprobante', () => {
    let comprobanteId: string;
    beforeEach(async () => {
      comprobanteId = (await repository.createComprobante(nuevo())).id;
    });
    const detalle = () => ({
      comprobante_id: comprobanteId,
      descripcion: 'x',
      cantidad: 1.1234567,
      precio_unitario: 2,
    });

    it('en bloque: NULL si falta en algunas filas, por defecto si falta en todas', async () => {
      const rows = await repository.createDetalles([
        { ...detalle(), descuento: 1.5 },
        detalle(),
      ]);
      expect(rows.map((r) => [r.descuento, r.orden, r.cantidad])).toEqual([
        ['1.50', 0, '1.123457'],
        [null, 0, '1.123457'],
      ]);
    });

    it('admite más filas que las que caben en 65535 parámetros', async () => {
      const rows = await repository.createTotales(
        Array.from({ length: 14000 }, (_, i) => ({
          comprobante_id: comprobanteId,
          codigo: '2',
          codigo_porcentaje: '4',
          base_imponible: i,
          valor: i,
        })),
      );
      expect(rows).toHaveLength(14000);
      expect(rows[13999].valor).toBe('13999.00');
    });

    it('una lista vacía no escribe nada', async () => {
      expect(await repository.createDetalles([])).toEqual([]);
      expect(await repository.createImpuestos([])).toEqual([]);
      expect(await repository.createPagos([])).toEqual([]);
      expect(await repository.createInfoAdicional([])).toEqual([]);
    });

    it('impuestos, pagos, adicionales, motivos y retenciones', async () => {
      await repository.executeInTransaction(async (tx) => {
        const [det] = await repository.createDetalles([detalle()], tx);
        await repository.createImpuestos(
          [
            {
              comprobante_detalle_id: det.id,
              codigo: '2',
              codigo_porcentaje: '4',
              valor: 0.15,
            },
          ],
          tx,
        );
        await repository.createDetallesAdicionales(
          [{ comprobante_detalle_id: det.id, nombre: 'n', valor: 'v' }],
          tx,
        );
        await repository.createPagos(
          [{ comprobante_id: comprobanteId, forma_pago: '01', total: 3 }],
          tx,
        );
        await repository.createMotivosNotaDebito(
          [{ comprobante_id: comprobanteId, razon: 'r', valor: 4.5 }],
          tx,
        );
        // `null` explícito: la columna tiene valor por defecto y no debe usarse
        await repository.createRetenciones(
          [
            {
              comprobante_id: comprobanteId,
              codigo: '1',
              codigo_retencion: '312',
              fecha_emision_doc_sustento: '2026-02-01',
              pago_loc_ext: null,
            },
          ],
          tx,
        );
      });

      expect(
        await filas(
          `SELECT i.valor, a.nombre, p.total, p.plazo, m.valor AS motivo, r.pago_loc_ext,
                  r.fecha_emision_doc_sustento::text AS sustento
           FROM comprobante_detalles d
           JOIN comprobante_impuestos i ON i.comprobante_detalle_id = d.id
           JOIN detalles_adicionales a ON a.comprobante_detalle_id = d.id
           JOIN comprobante_pagos p ON p.comprobante_id = d.comprobante_id
           JOIN motivos_nota_debito m ON m.comprobante_id = d.comprobante_id
           JOIN comprobante_retenciones r ON r.comprobante_id = d.comprobante_id`,
        ),
      ).toEqual([
        {
          valor: '0.15',
          nombre: 'n',
          total: '3.00',
          plazo: null,
          motivo: '4.50',
          pago_loc_ext: null,
          sustento: '2026-02-01',
        },
      ]);
    });

    it('destinatario y detalle de una guía', async () => {
      const destinatario = await repository.createDestinatarioGuia({
        comprobante_id: comprobanteId,
        identificacion_destinatario: '1710034065',
        razon_social_destinatario: 'Juan',
        fecha_emision_doc_sustento: '2026-02-01',
      });
      await repository.createDetalleGuia({
        destinatario_id: destinatario.id,
        codigo_interno: 'P',
        descripcion: 'd',
        cantidad: 10.5,
      });

      expect(
        await filas(
          `SELECT g.cantidad, d.email_destinatario,
                  d.fecha_emision_doc_sustento::text AS sustento
           FROM guia_detalles g JOIN guia_destinatarios d ON d.id = g.destinatario_id`,
        ),
      ).toEqual([
        { cantidad: '10.50', email_destinatario: null, sustento: '2026-02-01' },
      ]);
    });

    it('saveXml conserva la ruta que no se le vuelve a dar', async () => {
      await repository.saveXml({
        comprobante_id: comprobanteId,
        xml_firmado_path: 'f.xml',
      });
      const row = await repository.saveXml({
        comprobante_id: comprobanteId,
        xml_autorizado_path: 'a.xml',
      });
      expect(row).toMatchObject({
        xml_firmado_path: 'f.xml',
        xml_autorizado_path: 'a.xml',
      });
      expect(
        await repository.saveXml({
          comprobante_id: comprobanteId,
          xml_firmado_path: 'f2.xml',
        }),
      ).toMatchObject({
        id: row.id,
        xml_firmado_path: 'f2.xml',
        xml_autorizado_path: 'a.xml',
      });
    });
  });
});
