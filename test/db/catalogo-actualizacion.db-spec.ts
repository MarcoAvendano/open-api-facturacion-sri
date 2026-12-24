// Las respuestas HTTP y las filas de SQL directo llegan sin tipo
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { readFileSync } from 'fs';
import { join } from 'path';
import { connectTestDatabase, type TestDatabase } from './connect';

const script = readFileSync(
  join(
    __dirname,
    '../../database/actualizaciones/catalogo-clientes-productos.sql',
  ),
  'utf8',
);
const id = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

describe('database/actualizaciones/catalogo-clientes-productos.sql', () => {
  let db: TestDatabase;
  let deInit: unknown;

  const tablas = `('clientes', 'productos', 'comprobantes', 'comprobante_detalles')`;
  const esquema = async () => ({
    columnas: (
      await db.query(
        `SELECT table_name, column_name, data_type, character_maximum_length,
                is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name IN ${tablas}
         ORDER BY 1, 2`,
      )
    ).rows,
    constraints: (
      await db.query(
        `SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
         WHERE conrelid IN (SELECT ('public.' || x)::regclass
                            FROM unnest(ARRAY['clientes','productos','comprobantes','comprobante_detalles']) x)
         ORDER BY 1, 2`,
      )
    ).rows,
    indices: (
      await db.query(
        `SELECT indexname, indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename IN ${tablas} ORDER BY 1`,
      )
    ).rows,
  });

  /** Comprobante con su línea; devuelve su id. */
  async function sembrar(
    n: number,
    datos: Partial<{
      tipo: string;
      ambiente: string;
      estado: string;
      tipoId: string;
      identificacion: string;
      nombre: string;
      fecha: string;
      emisor: number;
    }> = {},
  ) {
    const d = {
      tipo: '01',
      ambiente: '2',
      estado: 'AUTORIZADO',
      tipoId: '05',
      identificacion: '1710034065',
      nombre: `N${n}`,
      fecha: '2026-01-01',
      emisor: 1,
      ...datos,
    };
    await db.query(
      `INSERT INTO comprobantes (id, emisor_id, punto_emision_id, tipo_comprobante,
         ambiente, secuencial, clave_acceso, fecha_emision, estado,
         receptor_tipo_identificacion, receptor_identificacion, receptor_razon_social)
       VALUES ($1, $2, $3, $4, $5, '1', $11, $6, $7, $8, $9, $10)`,
      [
        id(100 + n),
        id(10 + d.emisor),
        id(30 + d.emisor),
        d.tipo,
        d.ambiente,
        d.fecha,
        d.estado,
        d.tipoId,
        d.identificacion,
        d.nombre,
        id(100 + n),
      ],
    );
    await db.query(
      `INSERT INTO comprobante_detalles (comprobante_id, codigo_principal, descripcion, cantidad, precio_unitario)
       VALUES ($1, 'P-1', 'Linea', 1, 1)`,
      [id(100 + n)],
    );
  }

  beforeAll(async () => {
    db = await connectTestDatabase();
    deInit = await esquema();
    // Reconstruye el esquema anterior
    await db.query(
      `ALTER TABLE comprobantes DROP CONSTRAINT comprobantes_receptor_id_fkey;
       ALTER TABLE comprobante_detalles DROP CONSTRAINT comprobante_detalles_producto_id_fkey;
       DROP INDEX idx_comprobantes_receptor_id, idx_comprobante_detalles_producto_id;
       DROP TABLE clientes, productos;`,
    );
    for (const n of [1, 2]) {
      await db.query(
        `INSERT INTO tenants (id, nombre) VALUES ('${id(n)}', 'T${n}');
         INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz)
           VALUES ('${id(10 + n)}', '${id(n)}', '100000000000${n}', 'E', 'Q');
         INSERT INTO establecimientos (id, emisor_id, codigo, direccion)
           VALUES ('${id(20 + n)}', '${id(10 + n)}', '001', 'Q');
         INSERT INTO puntos_emision (id, establecimiento_id, codigo)
           VALUES ('${id(30 + n)}', '${id(20 + n)}', '001');`,
      );
    }
    await sembrar(1, { nombre: 'Viejo', fecha: '2025-01-01' });
    await sembrar(2, { nombre: 'Nuevo', identificacion: ' 1710034065 ' });
    await sembrar(3, {
      ambiente: '1',
      nombre: 'De pruebas',
      fecha: '2026-05-01',
    });
    await sembrar(4, { tipoId: '07', identificacion: '9999999999999' });
    await sembrar(5, { estado: 'PENDIENTE', identificacion: '1710034073' });
    await sembrar(6, { tipo: '07', identificacion: '1710034081' });
    await sembrar(7, { emisor: 2, nombre: 'Otro tenant' });
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  it('dos veces: deja el esquema de init.sql, crea y vincula sin borrar', async () => {
    const comprobantes = async () =>
      (
        await db.query(
          `SELECT c.id, c.estado, c.receptor_identificacion, c.receptor_razon_social
           FROM comprobantes c ORDER BY c.id`,
        )
      ).rows;
    const antes = await comprobantes();
    let primera: unknown;

    for (let vez = 0; vez < 2; vez++) {
      await db.query(script);
      expect(await esquema()).toEqual(deInit);
      expect(await comprobantes()).toEqual(antes);
      const clientes = (
        await db.query(
          `SELECT id, tenant_id, identificacion, razon_social, origen
           FROM clientes ORDER BY tenant_id`,
        )
      ).rows;
      expect(clientes).toMatchObject([
        {
          tenant_id: id(1),
          identificacion: '1710034065',
          razon_social: 'Nuevo',
        },
        { tenant_id: id(2), razon_social: 'Otro tenant' },
      ]);
      if (vez === 0) primera = clientes;
      else expect(clientes).toEqual(primera);

      const vinculos = (
        await db.query(
          `SELECT right(c.id::text, 3) AS n, right(cl.tenant_id::text, 1) AS t
           FROM comprobantes c LEFT JOIN clientes cl ON cl.id = c.receptor_id
           ORDER BY c.id`,
        )
      ).rows.map((r) => `${r.n}:${r.t}`);
      expect(vinculos).toEqual([
        '101:1',
        '102:1',
        '103:1',
        '104:null',
        '105:null',
        '106:null',
        '107:2',
      ]);
      expect((await db.query('SELECT 1 FROM productos')).rowCount).toBe(0);
    }
  });

  it('vincula líneas a productos ya creados, sin crear ninguno', async () => {
    await db.query(
      `INSERT INTO productos (tenant_id, codigo, nombre, precio) VALUES ('${id(1)}', 'P-1', 'x', 1)`,
    );
    await db.query(script);
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM comprobante_detalles d
       JOIN comprobantes c ON c.id = d.comprobante_id
       WHERE d.producto_id IS NOT NULL AND c.tipo_comprobante IN ('01','04')
         AND c.emisor_id = '${id(11)}'`,
    );
    expect(rows[0].n).toBe(5);
    expect((await db.query('SELECT 1 FROM productos')).rowCount).toBe(1);
  });
});
