import { sql, type SQL } from 'drizzle-orm';
import type { OrmTx } from '../../database/database.service';
import type { ClientesSelect, ProductosSelect } from '../../database/schema';

/** Lo que se recorta de los datos copiados en el comprobante. */
const BLANCOS = sql.raw(`E' \\t\\r\\n'`);

/**
 * Pone en fila, por tenant, los vínculos y las altas a mano: un alta nunca pasa
 * por alto un comprobante que se está vinculando, ni al revés. Se libera al
 * terminar la transacción.
 */
export async function bloquearCatalogo(tx: OrmTx, tenantId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`catalogo:${tenantId}`}, 0))`,
  );
}

const vincularReceptores = (tx: OrmTx, tenantId: string, filtro: SQL) =>
  tx.execute(sql`
    update comprobantes c set receptor_id = cl.id
    from emisores e, clientes cl
    where e.id = c.emisor_id and e.tenant_id = ${tenantId}
      and cl.tenant_id = e.tenant_id
      and c.receptor_id is null
      and c.tipo_comprobante in ('01', '04', '05')
      and cl.tipo_identificacion = c.receptor_tipo_identificacion
      and cl.identificacion = btrim(c.receptor_identificacion, ${BLANCOS})
      and ${filtro}`);

const vincularLineas = (tx: OrmTx, tenantId: string, filtro: SQL) =>
  tx.execute(sql`
    update comprobante_detalles d set producto_id = p.id
    from comprobantes c, emisores e, productos p
    where c.id = d.comprobante_id and e.id = c.emisor_id
      and e.tenant_id = ${tenantId} and p.tenant_id = e.tenant_id
      and d.producto_id is null
      and c.tipo_comprobante in ('01', '04')
      and p.codigo = btrim(d.codigo_principal, ${BLANCOS})
      and ${filtro}`);

/** Los comprobantes del tenant que ya tenían a este cliente. */
export const vincularAnterioresCliente = (tx: OrmTx, cliente: ClientesSelect) =>
  vincularReceptores(tx, cliente.tenant_id, sql`cl.id = ${cliente.id}`);

export const vincularAnterioresProducto = (
  tx: OrmTx,
  producto: ProductosSelect,
) => vincularLineas(tx, producto.tenant_id, sql`p.id = ${producto.id}`);

/**
 * Vincula un comprobante guardado usando solo su copia de los datos. Crea lo
 * que falte si es de producción y está AUTORIZADO; un producto, además, solo si
 * se emitió por API key. Nunca modifica el catálogo y se puede repetir.
 */
export async function vincularComprobante(
  tx: OrmTx,
  tenantId: string,
  comprobanteId: string,
) {
  const creable = sql`c.ambiente = '2' and c.estado = 'AUTORIZADO'`;
  const origen = sql`case when c.tipo_sistema_externo = 'API' then 'API' else 'PORTAL' end`;

  await tx.execute(sql`
    insert into clientes (tenant_id, tipo_identificacion, identificacion,
      razon_social, direccion, email, telefono, origen)
    select ${tenantId}::uuid, c.receptor_tipo_identificacion,
      btrim(c.receptor_identificacion, ${BLANCOS}),
      btrim(c.receptor_razon_social, ${BLANCOS}), c.receptor_direccion,
      c.receptor_email, c.receptor_telefono, ${origen}
    from comprobantes c
    where c.id = ${comprobanteId} and ${creable}
      and c.tipo_comprobante in ('01', '04', '05')
      and c.receptor_tipo_identificacion in ('04', '05', '06', '08')
      and btrim(c.receptor_identificacion, ${BLANCOS}) <> ''
      and btrim(c.receptor_razon_social, ${BLANCOS}) <> ''
    on conflict (tenant_id, tipo_identificacion, identificacion) do nothing`);
  await vincularReceptores(tx, tenantId, sql`c.id = ${comprobanteId}`);

  // En orden de código: dos transacciones no se bloquean entre sí al insertar
  await tx.execute(sql`
    insert into productos (tenant_id, codigo, codigo_auxiliar, nombre, precio,
      codigo_porcentaje_iva, origen)
    select distinct on (x.codigo) ${tenantId}::uuid, x.codigo,
      nullif(btrim(d.codigo_auxiliar, ${BLANCOS}), ''), d.descripcion,
      d.precio_unitario,
      (select i.codigo_porcentaje from comprobante_impuestos i
        where i.comprobante_detalle_id = d.id and i.codigo = '2' limit 1),
      'API'
    from comprobantes c
    join comprobante_detalles d on d.comprobante_id = c.id
    cross join lateral (
      select btrim(d.codigo_principal, ${BLANCOS}) as codigo
    ) x
    where c.id = ${comprobanteId} and ${creable}
      and c.tipo_sistema_externo = 'API'
      and c.tipo_comprobante in ('01', '04')
      and x.codigo <> ''
    order by x.codigo, d.orden, d.id
    on conflict (tenant_id, codigo) do nothing`);
  await vincularLineas(tx, tenantId, sql`c.id = ${comprobanteId}`);
}
