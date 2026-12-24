import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Cache } from 'cache-manager';
import { SriRepositoryService } from '../../src/modules/sri/services/sri-repository.service';
import { Ambiente } from '../../src/modules/sri/constants';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const EMISOR_A = id(1);
const EMISOR_B = id(2);
const PUNTO_A = id(21);
const PUNTO_B = id(22);
const clave = (n: number) => String(n).padStart(49, '0');

describe('SriRepositoryService: lecturas', () => {
  let db: TestDatabase;
  let repository: SriRepositoryService;
  const almacen = new Map<string, string>();
  // Serializa como Redis: lo leído no comparte referencias ni conserva `Date`
  const cache = {
    get: (key: string) => {
      const value = almacen.get(key);
      return Promise.resolve(
        value === undefined ? undefined : (JSON.parse(value) as unknown),
      );
    },
    set: (key: string, value: unknown) => {
      almacen.set(key, JSON.stringify(value));
      return Promise.resolve();
    },
  } as unknown as Cache;
  const config = {
    get: (_key: string, defaultValue?: unknown) => defaultValue,
  } as ConfigService;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new SriRepositoryService(db, config, cache);
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  beforeEach(async () => {
    almacen.clear();
    await db.query('TRUNCATE emisores, sistema_config CASCADE');
    await db.query(
      `INSERT INTO emisores (id, ruc, razon_social, direccion_matriz, certificado_p12)
       VALUES ('${EMISOR_A}', '1790000000001', 'A', 'Quito', '\\x0102'),
              ('${EMISOR_B}', '1790000000002', 'B', 'Loja', NULL)`,
    );
    await db.query(
      `INSERT INTO establecimientos (id, emisor_id, codigo, direccion)
       VALUES ('${id(11)}', '${EMISOR_A}', '001', 'Sucursal A'),
              ('${id(12)}', '${EMISOR_B}', '002', 'Sucursal B')`,
    );
    await db.query(
      `INSERT INTO puntos_emision (id, establecimiento_id, codigo)
       VALUES ('${PUNTO_A}', '${id(11)}', '003'), ('${PUNTO_B}', '${id(12)}', '004')`,
    );
  });

  async function insertar(
    n: number,
    {
      emisor = EMISOR_A,
      createdAt = `2026-03-01 10:00:00.${String(n).padStart(6, '0')}+00`,
      estado = 'PENDIENTE',
    } = {},
  ) {
    await db.query(
      `INSERT INTO comprobantes (id, emisor_id, punto_emision_id, tipo_comprobante,
         ambiente, secuencial, clave_acceso, fecha_emision, estado,
         total_sin_impuestos, importe_total, created_at)
       VALUES ($1, $2, $3, '01', '1', $4, $5, '2026-03-01', $6, 10, 11.5, $7)`,
      [
        id(100 + n),
        emisor,
        emisor === EMISOR_A ? PUNTO_A : PUNTO_B,
        String(n),
        clave(n),
        estado,
        createdAt,
      ],
    );
  }

  const total = (n: number, valor: string | null, codigo = '2') =>
    db.query(
      `INSERT INTO comprobante_totales (comprobante_id, codigo, codigo_porcentaje, valor)
       VALUES ($1, $2, '4', $3)`,
      [id(100 + n), codigo, valor],
    );

  const cursorDe = (row: { id: string; created_at: unknown }) =>
    Buffer.from(
      JSON.stringify({ createdAt: row.created_at, id: row.id }),
    ).toString('base64');

  /** Recorre todas las páginas como lo hace SriService. */
  async function paginar(limit: number) {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const { data } = await repository.findComprobantes({ limit, cursor });
      const rows = data.slice(0, limit);
      ids.push(...rows.map((row) => row.id));
      if (data.length <= limit) return ids;
      cursor = cursorDe(rows[rows.length - 1]);
    }
    throw new Error('La paginación no termina');
  }

  describe('paginación por cursor', () => {
    it.each([1, 2, 3])(
      'no salta filas del mismo milisegundo (límite %i)',
      async (limit) => {
        // Los microsegundos van al revés que los ids: manda created_at
        const micros = ['123900', '123800', '123700', '123700', '123000'];
        for (const [i, micro] of micros.entries()) {
          await insertar(i + 1, {
            createdAt: `2026-03-01 10:00:00.${micro}+00`,
          });
        }
        expect(await paginar(limit)).toEqual([101, 102, 104, 103, 105].map(id));
      },
    );

    it('respeta un cursor ya emitido cuya fila no existe', async () => {
      await insertar(1, { createdAt: '2026-03-01 10:00:00.100+00' });
      await insertar(2, { createdAt: '2026-03-01 10:00:00.200+00' });
      const cursor = cursorDe({
        id: id(999),
        created_at: '2026-03-01T10:00:00.150Z',
      });
      const { data } = await repository.findComprobantes({ limit: 5, cursor });
      expect(data.map((row) => row.id)).toEqual([id(101)]);
    });

    it('no toma la fecha de una fila que no es la del cursor', async () => {
      await insertar(1, { createdAt: '2026-03-01 10:00:00.100+00' });
      await insertar(2, { createdAt: '2026-03-01 10:00:00.200+00' });
      const cursor = cursorDe({
        id: id(102),
        created_at: '2026-03-01T10:00:00.150Z',
      });
      const { data } = await repository.findComprobantes({ limit: 5, cursor });
      expect(data.map((row) => row.id)).toEqual([id(101)]);
    });

    it('rechaza con 400 un cursor ilegible', async () => {
      await expect(
        repository.findComprobantes({ limit: 5, cursor: 'no-es-json' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findComprobantes', () => {
    it('suma los impuestos de cada fila y devuelve texto', async () => {
      await insertar(1);
      await insertar(2, { emisor: EMISOR_B, estado: 'AUTORIZADO' });
      await insertar(3);
      await total(1, '1.50');
      await total(1, '0.25', '3');
      await total(2, '7.00');

      const result = await repository.findComprobantes({ limit: 10 });
      expect(result.total).toBe(3);
      expect(result.data.map((row) => row.total_impuestos)).toEqual([
        '0',
        '7.00',
        '1.75',
      ]);
      expect(result.data[1]).toMatchObject({
        ruc_emisor: '1790000000002',
        establecimiento: '002',
        punto_emision: '004',
        estado: 'AUTORIZADO',
        subtotal: '10.00',
        total: '11.50',
        fecha_emision: new Date(2026, 2, 1),
      });
    });

    it('cada página trae filas distintas, y el cursor ignora la página', async () => {
      for (const n of [1, 2, 3, 4, 5]) await insertar(n);
      const pagina = async (page?: number, cursor?: string) => {
        const { data, total } = await repository.findComprobantes({
          limit: 2,
          page,
          cursor,
        });
        // La fila de más indica que hay otra página
        return {
          total,
          filas: data.slice(0, 2).map((row) => row.clave_acceso),
          sigue: data.length > 2,
        };
      };

      expect(await pagina(1)).toEqual({
        total: 5,
        filas: [clave(5), clave(4)],
        sigue: true,
      });
      expect(await pagina()).toEqual(await pagina(1));
      expect(await pagina(2)).toEqual({
        total: 5,
        filas: [clave(3), clave(2)],
        sigue: true,
      });
      expect(await pagina(3)).toEqual({
        total: 5,
        filas: [clave(1)],
        sigue: false,
      });
      expect(await pagina(4)).toEqual({ total: 5, filas: [], sigue: false });

      const { data } = await repository.findComprobantes({ limit: 2 });
      const cursor = Buffer.from(
        JSON.stringify({ createdAt: data[1].created_at, id: data[1].id }),
      ).toString('base64');
      expect((await pagina(3, cursor)).filas).toEqual([clave(3), clave(2)]);
    });

    it('filtra, y una lista vacía no filtra', async () => {
      await insertar(1);
      await insertar(2, { emisor: EMISOR_B, estado: 'AUTORIZADO' });
      const claves = async (
        filters: Omit<
          Parameters<typeof repository.findComprobantes>[0],
          'limit'
        >,
      ) =>
        (await repository.findComprobantes({ ...filters, limit: 10 })).data.map(
          (row) => row.clave_acceso,
        );

      expect(await claves({ emisorIds: [EMISOR_B] })).toEqual([clave(2)]);
      expect(await claves({ emisorIds: [] })).toEqual([clave(2), clave(1)]);
      expect(
        await claves({ emisorIds: [], rucEmisor: '1790000000001' }),
      ).toEqual([clave(1)]);
      expect(await claves({ estados: ['AUTORIZADO', 'X'] })).toEqual([
        clave(2),
      ]);
      expect(await claves({ estados: [], estado: 'PENDIENTE' })).toEqual([
        clave(1),
      ]);
      expect(
        await claves({ establecimiento: '002', puntoEmision: '004' }),
      ).toEqual([clave(2)]);
      expect(
        await claves({ fechaDesde: '2026-03-01', fechaHasta: '2026-03-01' }),
      ).toHaveLength(2);
      expect(await claves({ fechaDesde: '2026-03-02' })).toEqual([]);
    });

    it('filtra por ambiente las filas y el total', async () => {
      await insertar(1);
      await insertar(2);
      await insertar(3);
      await db.query(
        `UPDATE comprobantes SET ambiente = '2' WHERE id = '${id(102)}'`,
      );
      const listar = async (ambiente?: Ambiente) => {
        const result = await repository.findComprobantes({
          ambiente,
          limit: 10,
        });
        return [result.total, result.data.map((row) => row.id)];
      };

      expect(await listar(Ambiente.PRODUCCION)).toEqual([1, [id(102)]]);
      expect(await listar(Ambiente.PRUEBAS)).toEqual([2, [id(103), id(101)]]);
      expect((await listar())[0]).toBe(3);
    });

    it('pide una fila de más y rechaza un límite negativo', async () => {
      await insertar(1);
      await insertar(2);
      await insertar(3);
      expect(
        (await repository.findComprobantes({ limit: 1 })).data,
      ).toHaveLength(2);
      await expect(
        repository.findComprobantes({ limit: -5 }),
      ).rejects.toMatchObject({ code: '2201W' });
    });
  });

  describe('detalle del comprobante', () => {
    it('une emisor, punto y XML con la suma de sus totales', async () => {
      await insertar(1);
      await insertar(2);
      await total(2, '9.00');

      const sinXml = await repository.findComprobanteConDetalles(clave(1));
      expect(sinXml).toMatchObject({
        estado: 'PENDIENTE',
        establecimiento: '001',
        punto_emision: '003',
        direccion_establecimiento: 'Sucursal A',
        total_descuento: '0.00',
        total_impuestos: '0',
        subtotal: '10.00',
        total_sin_impuestos: '10.00',
        xml_disponible: false,
        fecha_emision: new Date(2026, 2, 1),
        doc_modificado_fecha: null,
      });

      await db.query(
        `INSERT INTO comprobante_xmls (comprobante_id, xml_firmado_path) VALUES ('${id(101)}', 'f.xml')`,
      );
      expect(
        (await repository.findComprobanteConDetalles(clave(1)))?.xml_disponible,
      ).toBe(true);
      expect(await repository.findXmlFirmado(id(101))).toBe('f.xml');
      expect(await repository.findXmlAutorizado(id(101))).toBeNull();
      expect(await repository.findXmlByComprobanteId(id(101))).toEqual({
        xml_firmado_path: 'f.xml',
        xml_autorizado_path: null,
      });
      expect(await repository.findXmlByComprobanteId(id(102))).toBeNull();
    });

    it('no encuentra una clave desconocida', async () => {
      expect(
        await repository.findComprobanteByClaveAcceso(clave(9)),
      ).toBeNull();
      expect(await repository.findComprobanteConDetalles(clave(9))).toBeFalsy();
    });

    it('propaga el código de error de PostgreSQL', async () => {
      await expect(
        repository.findTotalesByComprobanteId('x'),
      ).rejects.toMatchObject({ code: '22P02' });
    });

    it('sin la tabla info_adicional devuelve una lista vacía', async () => {
      await db.query('ALTER TABLE info_adicional RENAME TO info_adicional_x');
      try {
        expect(
          await repository.findInfoAdicionalByComprobanteId(id(101)),
        ).toEqual([]);
      } finally {
        await db.query('ALTER TABLE info_adicional_x RENAME TO info_adicional');
      }
    });
  });

  describe('emisor y punto de emisión', () => {
    it('cachea lo que usa la emisión, sin el certificado ni sus contraseñas', async () => {
      await db.query(
        `UPDATE emisores SET certificado_nombre = 'a', certificado_password = 'plano',
         certificado_password_encrypted = 'cifrada' WHERE id = '${EMISOR_A}'`,
      );
      const emisor = await repository.findEmisorByRuc('1790000000001');
      expect(emisor).toEqual({
        id: EMISOR_A,
        certificado_nombre: 'a',
        tiene_p12: true,
        tiene_password: true,
      });
      expect(almacen.get('emisor:ruc:1790000000001')).toBe(
        JSON.stringify(emisor),
      );
      expect(await repository.findEmisorByRuc('1790000000002')).toEqual({
        id: EMISOR_B,
        certificado_nombre: null,
        tiene_p12: false,
        tiene_password: false,
      });
      await db.query(
        `UPDATE emisores SET certificado_password_encrypted = '' WHERE id = '${EMISOR_A}'`,
      );
      almacen.clear();
      expect(
        (await repository.findEmisorByRuc('1790000000001'))?.tiene_password,
      ).toBe(false);

      await db.query(`UPDATE emisores SET estado = 'INACTIVO'`);
      expect((await repository.findEmisorByRuc('1790000000001'))?.id).toBe(
        EMISOR_A,
      );
      almacen.clear();
      expect(await repository.findEmisorByRuc('1790000000002')).toBeNull();
    });

    it('solo encuentra un punto activo del emisor', async () => {
      expect(await repository.findPuntoEmision(EMISOR_A, '001', '003')).toEqual(
        {
          punto_emision_id: PUNTO_A,
          establecimiento_id: id(11),
        },
      );
      expect(almacen.has(`punto-emision:${EMISOR_A}:001:003`)).toBe(true);
      expect(
        await repository.findPuntoEmision(EMISOR_A, '002', '004'),
      ).toBeNull();
      await db.query(`UPDATE puntos_emision SET estado = 'INACTIVO'`);
      expect(
        await repository.findPuntoEmision(EMISOR_B, '002', '004'),
      ).toBeNull();
    });
  });

  describe('lecturas de los servicios', () => {
    it('lee el RUC del proveedor', async () => {
      expect(await repository.findProveedorRuc()).toBeNull();
      await db.query(
        `INSERT INTO sistema_config (clave, valor) VALUES ('PROVEEDOR_RUC', '1790000000009')`,
      );
      expect(await repository.findProveedorRuc()).toBe('1790000000009');
    });

    it('detecta una retención ISD con catálogo activo', async () => {
      await insertar(1);
      await db.query('TRUNCATE catalogo_retenciones CASCADE');
      await db.query(
        `INSERT INTO catalogo_retenciones (codigo, tipo, descripcion, porcentaje, activo)
         VALUES ('6', 'ISD', 'ISD', 5, true)`,
      );
      expect(await repository.existsRetencionIsd(id(101))).toBe(false);
      await db.query(
        `INSERT INTO comprobante_retenciones (comprobante_id, codigo, codigo_retencion)
         VALUES ('${id(101)}', '6', '4580')`,
      );
      expect(await repository.existsRetencionIsd(id(101))).toBe(true);
      await db.query('UPDATE catalogo_retenciones SET activo = false');
      expect(await repository.existsRetencionIsd(id(101))).toBe(false);
    });
  });
});
