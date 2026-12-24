import { sql } from 'drizzle-orm';
import {
  boolean,
  foreignKey,
  inet,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { UserRole } from '../modules/auth/dto/auth.dto';
import type { Ambiente } from '../modules/sri/constants/sri.enums';
import { bytea, localDate } from './column-types';

/**
 * Esquema tipado de la base. La fuente de verdad es database/init.sql: todo
 * cambio de columnas se hace allí y se refleja aquí. `pnpm run test:db` falla
 * si ambos difieren. Los índices no se declaran porque no afectan a los tipos.
 *
 * Las claves van en snake_case para conservar la forma de las filas que ya
 * consumen los servicios, la caché y las respuestas de la API.
 *
 * Cada tabla exporta sus tipos junto a ella: <Tabla>Select (fila leída),
 * <Tabla>Insert (alta) y <Tabla>Update (cambios parciales, sin `id`).
 */
type UpdateOf<Insert> = Partial<Omit<Insert, 'id'>>;

export type EstadoCatalogo = 'ACTIVO' | 'INACTIVO';
export type OrigenCatalogo = 'PORTAL' | 'API';

export const user_role = pgEnum('user_role', ['SUPERADMIN', 'ADMIN', 'USER']);

export const catalogo_impuestos = pgTable(
  'catalogo_impuestos',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    nombre: varchar({ length: 100 }).notNull(),
    descripcion: varchar({ length: 300 }),
    activo: boolean().default(true),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [unique('catalogo_impuestos_codigo_key').on(table.codigo)],
);
export type CatalogoImpuestosSelect = typeof catalogo_impuestos.$inferSelect;
export type CatalogoImpuestosInsert = typeof catalogo_impuestos.$inferInsert;
export type CatalogoImpuestosUpdate = UpdateOf<CatalogoImpuestosInsert>;

export const catalogo_documentos_sustento = pgTable(
  'catalogo_documentos_sustento',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    descripcion: varchar({ length: 200 }).notNull(),
    activo: boolean().default(true),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    unique('catalogo_documentos_sustento_codigo_key').on(table.codigo),
  ],
);
export type CatalogoDocumentosSustentoSelect =
  typeof catalogo_documentos_sustento.$inferSelect;
export type CatalogoDocumentosSustentoInsert =
  typeof catalogo_documentos_sustento.$inferInsert;
export type CatalogoDocumentosSustentoUpdate =
  UpdateOf<CatalogoDocumentosSustentoInsert>;

export const catalogo_formas_pago = pgTable(
  'catalogo_formas_pago',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    descripcion: varchar({ length: 100 }).notNull(),
    activo: boolean().default(true),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [unique('catalogo_formas_pago_codigo_key').on(table.codigo)],
);
export type CatalogoFormasPagoSelect = typeof catalogo_formas_pago.$inferSelect;
export type CatalogoFormasPagoInsert = typeof catalogo_formas_pago.$inferInsert;
export type CatalogoFormasPagoUpdate = UpdateOf<CatalogoFormasPagoInsert>;

export const catalogo_motivos_traslado = pgTable(
  'catalogo_motivos_traslado',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    descripcion: varchar({ length: 200 }).notNull(),
    activo: boolean().default(true),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [unique('catalogo_motivos_traslado_codigo_key').on(table.codigo)],
);
export type CatalogoMotivosTrasladoSelect =
  typeof catalogo_motivos_traslado.$inferSelect;
export type CatalogoMotivosTrasladoInsert =
  typeof catalogo_motivos_traslado.$inferInsert;
export type CatalogoMotivosTrasladoUpdate =
  UpdateOf<CatalogoMotivosTrasladoInsert>;

export const catalogo_retenciones = pgTable(
  'catalogo_retenciones',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    tipo: varchar({ length: 10 }).notNull(),
    codigo: varchar({ length: 10 }).notNull(),
    descripcion: varchar({ length: 500 }).notNull(),
    porcentaje: numeric({ precision: 5, scale: 2 }).notNull(),
    vigente_desde: localDate()
      .default(sql`CURRENT_DATE`)
      .notNull(),
    vigente_hasta: localDate(),
    activo: boolean().default(true),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    unique('catalogo_retenciones_tipo_codigo_vigente_desde_key').on(
      table.tipo,
      table.codigo,
      table.vigente_desde,
    ),
  ],
);
export type CatalogoRetencionesSelect =
  typeof catalogo_retenciones.$inferSelect;
export type CatalogoRetencionesInsert =
  typeof catalogo_retenciones.$inferInsert;
export type CatalogoRetencionesUpdate = UpdateOf<CatalogoRetencionesInsert>;

export const catalogo_tipos_identificacion = pgTable(
  'catalogo_tipos_identificacion',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    descripcion: varchar({ length: 100 }).notNull(),
    longitud: integer(),
    regex_validacion: varchar({ length: 100 }),
    activo: boolean().default(true),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    unique('catalogo_tipos_identificacion_codigo_key').on(table.codigo),
  ],
);
export type CatalogoTiposIdentificacionSelect =
  typeof catalogo_tipos_identificacion.$inferSelect;
export type CatalogoTiposIdentificacionInsert =
  typeof catalogo_tipos_identificacion.$inferInsert;
export type CatalogoTiposIdentificacionUpdate =
  UpdateOf<CatalogoTiposIdentificacionInsert>;

export const emisores = pgTable(
  'emisores',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    tenant_id: uuid(),
    ruc: varchar({ length: 13 }).notNull(),
    razon_social: varchar({ length: 300 }).notNull(),
    nombre_comercial: varchar({ length: 300 }),
    direccion_matriz: text().notNull(),
    obligado_contabilidad: boolean().default(false),
    contribuyente_especial: varchar({ length: 20 }),
    agente_retencion: varchar({ length: 5 }),
    contribuyente_rimpe: boolean().default(false),
    certificado_p12: bytea(),
    certificado_password: text(),
    ambiente: varchar({ length: 20 }).default('1'),
    estado: varchar({ length: 20 }).default('ACTIVO'),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    certificado_nombre: varchar({ length: 255 }),
    certificado_password_encrypted: text(),
    certificado_valido_hasta: timestamp({ withTimezone: true, mode: 'date' }),
    certificado_sujeto: text(),
    certificado_updated_at: timestamp({ withTimezone: true, mode: 'date' }),
    logo: bytea(),
    logo_tipo: varchar({ length: 20 }),
  },
  (table) => [
    foreignKey({
      columns: [table.tenant_id],
      foreignColumns: [tenants.id],
      name: 'emisores_tenant_id_fkey',
    }).onDelete('cascade'),
    unique('emisores_ruc_key').on(table.ruc),
    unique('emisores_tenant_id_key').on(table.tenant_id),
  ],
);
export type EmisoresSelect = typeof emisores.$inferSelect;
export type EmisoresInsert = typeof emisores.$inferInsert;
export type EmisoresUpdate = UpdateOf<EmisoresInsert>;

export const comprobante_impuestos = pgTable(
  'comprobante_impuestos',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_detalle_id: uuid().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    codigo_porcentaje: varchar({ length: 4 }).notNull(),
    tarifa: numeric({ precision: 8, scale: 2 }),
    base_imponible: numeric({ precision: 18, scale: 2 }),
    valor: numeric({ precision: 18, scale: 2 }),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_detalle_id],
      foreignColumns: [comprobante_detalles.id],
      name: 'comprobante_impuestos_comprobante_detalle_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type ComprobanteImpuestosSelect =
  typeof comprobante_impuestos.$inferSelect;
export type ComprobanteImpuestosInsert =
  typeof comprobante_impuestos.$inferInsert;
export type ComprobanteImpuestosUpdate = UpdateOf<ComprobanteImpuestosInsert>;

export const puntos_emision = pgTable(
  'puntos_emision',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    establecimiento_id: uuid().notNull(),
    codigo: varchar({ length: 3 }).notNull(),
    descripcion: varchar({ length: 100 }),
    estado: varchar({ length: 20 }).default('ACTIVO'),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.establecimiento_id],
      foreignColumns: [establecimientos.id],
      name: 'puntos_emision_establecimiento_id_fkey',
    }).onDelete('cascade'),
    unique('puntos_emision_establecimiento_id_codigo_key').on(
      table.establecimiento_id,
      table.codigo,
    ),
  ],
);
export type PuntosEmisionSelect = typeof puntos_emision.$inferSelect;
export type PuntosEmisionInsert = typeof puntos_emision.$inferInsert;
export type PuntosEmisionUpdate = UpdateOf<PuntosEmisionInsert>;

export const guia_destinatarios = pgTable(
  'guia_destinatarios',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    comprobante_id: uuid().notNull(),
    identificacion_destinatario: varchar({ length: 20 }).notNull(),
    razon_social_destinatario: varchar({ length: 300 }).notNull(),
    dir_destinatario: varchar({ length: 300 }),
    motivo_traslado: varchar({ length: 300 }),
    doc_aduanero_unico: varchar({ length: 20 }),
    cod_estab_destino: varchar({ length: 3 }),
    ruta: varchar({ length: 300 }),
    cod_doc_sustento: varchar({ length: 2 }),
    num_doc_sustento: varchar({ length: 17 }),
    fecha_emision_doc_sustento: localDate(),
    num_aut_doc_sustento: varchar({ length: 49 }),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    tipo_identificacion_destinatario: varchar({ length: 2 }),
    email_destinatario: varchar({ length: 255 }),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'guia_destinatarios_comprobante_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type GuiaDestinatariosSelect = typeof guia_destinatarios.$inferSelect;
export type GuiaDestinatariosInsert = typeof guia_destinatarios.$inferInsert;
export type GuiaDestinatariosUpdate = UpdateOf<GuiaDestinatariosInsert>;

export const guia_detalles = pgTable(
  'guia_detalles',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    destinatario_id: uuid().notNull(),
    codigo_interno: varchar({ length: 25 }).notNull(),
    codigo_adicional: varchar({ length: 25 }),
    descripcion: varchar({ length: 300 }).notNull(),
    cantidad: numeric({ precision: 14, scale: 2 }).notNull(),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.destinatario_id],
      foreignColumns: [guia_destinatarios.id],
      name: 'guia_detalles_destinatario_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type GuiaDetallesSelect = typeof guia_detalles.$inferSelect;
export type GuiaDetallesInsert = typeof guia_detalles.$inferInsert;
export type GuiaDetallesUpdate = UpdateOf<GuiaDetallesInsert>;

export const secuenciales = pgTable(
  'secuenciales',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    punto_emision_id: uuid().notNull(),
    tipo_comprobante: varchar({ length: 2 }).notNull(),
    ultimo_secuencial: integer().default(0),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    ambiente: varchar({ length: 1 }).$type<Ambiente>().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.punto_emision_id],
      foreignColumns: [puntos_emision.id],
      name: 'secuenciales_punto_emision_id_fkey',
    }).onDelete('cascade'),
    unique('secuenciales_punto_tipo_ambiente_key').on(
      table.punto_emision_id,
      table.tipo_comprobante,
      table.ambiente,
    ),
  ],
);
export type SecuencialesSelect = typeof secuenciales.$inferSelect;
export type SecuencialesInsert = typeof secuenciales.$inferInsert;
export type SecuencialesUpdate = UpdateOf<SecuencialesInsert>;

export const auditoria = pgTable(
  'auditoria',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    usuario_id: uuid(),
    usuario_email: varchar({ length: 255 }),
    tenant_id: uuid(),
    ip_address: inet(),
    user_agent: text(),
    accion: varchar({ length: 50 }).notNull(),
    recurso: varchar({ length: 100 }).notNull(),
    recurso_id: varchar({ length: 255 }),
    descripcion: text(),
    datos_anteriores: jsonb(),
    datos_nuevos: jsonb(),
    metadata: jsonb(),
    exitoso: boolean().default(true),
    error: text(),
    duracion_ms: integer(),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.usuario_id],
      foreignColumns: [usuarios.id],
      name: 'auditoria_usuario_id_fkey',
    }),
  ],
);
export type AuditoriaSelect = typeof auditoria.$inferSelect;
export type AuditoriaInsert = typeof auditoria.$inferInsert;
export type AuditoriaUpdate = UpdateOf<AuditoriaInsert>;

export const clientes = pgTable(
  'clientes',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    tenant_id: uuid().notNull(),
    tipo_identificacion: varchar({ length: 2 }).notNull(),
    identificacion: varchar({ length: 20 }).notNull(),
    razon_social: varchar({ length: 300 }).notNull(),
    direccion: text(),
    email: varchar({ length: 255 }),
    telefono: varchar({ length: 20 }),
    estado: varchar({ length: 10 })
      .$type<EstadoCatalogo>()
      .default('ACTIVO')
      .notNull(),
    origen: varchar({ length: 10 })
      .$type<OrigenCatalogo>()
      .default('PORTAL')
      .notNull(),
    created_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenant_id],
      foreignColumns: [tenants.id],
      name: 'clientes_tenant_id_fkey',
    }).onDelete('cascade'),
    unique('clientes_tenant_identificacion_key').on(
      table.tenant_id,
      table.tipo_identificacion,
      table.identificacion,
    ),
  ],
);
export type ClientesSelect = typeof clientes.$inferSelect;
export type ClientesInsert = typeof clientes.$inferInsert;
export type ClientesUpdate = UpdateOf<ClientesInsert>;

export const productos = pgTable(
  'productos',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    tenant_id: uuid().notNull(),
    codigo: varchar({ length: 25 }).notNull(),
    codigo_auxiliar: varchar({ length: 25 }),
    nombre: varchar({ length: 300 }).notNull(),
    precio: numeric({ precision: 18, scale: 6 }).notNull(),
    codigo_porcentaje_iva: varchar({ length: 4 }),
    estado: varchar({ length: 10 })
      .$type<EstadoCatalogo>()
      .default('ACTIVO')
      .notNull(),
    origen: varchar({ length: 10 })
      .$type<OrigenCatalogo>()
      .default('PORTAL')
      .notNull(),
    created_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenant_id],
      foreignColumns: [tenants.id],
      name: 'productos_tenant_id_fkey',
    }).onDelete('cascade'),
    unique('productos_tenant_codigo_key').on(table.tenant_id, table.codigo),
  ],
);
export type ProductosSelect = typeof productos.$inferSelect;
export type ProductosInsert = typeof productos.$inferInsert;
export type ProductosUpdate = UpdateOf<ProductosInsert>;

export const comprobantes = pgTable(
  'comprobantes',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    emisor_id: uuid().notNull(),
    punto_emision_id: uuid().notNull(),
    receptor_id: uuid(),
    tipo_comprobante: varchar({ length: 2 }).notNull(),
    ambiente: varchar({ length: 1 }).notNull(),
    tipo_emision: varchar({ length: 1 }).default('1'),
    secuencial: varchar({ length: 9 }).notNull(),
    clave_acceso: varchar({ length: 49 }),
    fecha_emision: localDate().notNull(),
    estado: varchar({ length: 20 }).default('PENDIENTE'),
    estado_sri: varchar({ length: 20 }),
    fecha_autorizacion: timestamp({ withTimezone: true, mode: 'date' }),
    numero_autorizacion: varchar({ length: 49 }),
    total_sin_impuestos: numeric({ precision: 18, scale: 2 }),
    total_descuento: numeric({ precision: 18, scale: 2 }).default('0'),
    importe_total: numeric({ precision: 18, scale: 2 }),
    propina: numeric({ precision: 18, scale: 2 }),
    moneda: varchar({ length: 15 }).default('DOLAR'),
    receptor_tipo_identificacion: varchar({ length: 2 }),
    receptor_identificacion: varchar({ length: 20 }),
    receptor_razon_social: varchar({ length: 300 }),
    receptor_direccion: text(),
    receptor_email: varchar({ length: 255 }),
    receptor_telefono: varchar({ length: 20 }),
    doc_modificado_tipo: varchar({ length: 2 }),
    doc_modificado_numero: varchar({ length: 20 }),
    doc_modificado_fecha: localDate(),
    motivo: text(),
    valor_modificacion: numeric({ precision: 18, scale: 2 }),
    rise: varchar({ length: 40 }),
    periodo_fiscal: varchar({ length: 7 }),
    dir_partida: text(),
    placa: varchar({ length: 20 }),
    ruc_transportista: varchar({ length: 13 }),
    razon_social_transportista: varchar({ length: 300 }),
    tipo_identificacion_transportista: varchar({ length: 2 }),
    fecha_ini_transporte: localDate(),
    fecha_fin_transporte: localDate(),
    guia_remision: varchar({ length: 20 }),
    id_referencia_externa: varchar({ length: 100 }),
    tipo_sistema_externo: varchar({ length: 50 }),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.emisor_id],
      foreignColumns: [emisores.id],
      name: 'comprobantes_emisor_id_fkey',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.punto_emision_id],
      foreignColumns: [puntos_emision.id],
      name: 'comprobantes_punto_emision_id_fkey',
    }),
    foreignKey({
      columns: [table.receptor_id],
      foreignColumns: [clientes.id],
      name: 'comprobantes_receptor_id_fkey',
    }).onDelete('set null'),
    unique('comprobantes_clave_acceso_key').on(table.clave_acceso),
  ],
);
export type ComprobantesSelect = typeof comprobantes.$inferSelect;
export type ComprobantesInsert = typeof comprobantes.$inferInsert;
export type ComprobantesUpdate = UpdateOf<ComprobantesInsert>;

export const referencias_externas = pgTable(
  'referencias_externas',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    emisor_id: uuid().notNull(),
    ambiente: varchar({ length: 1 }).notNull(),
    tipo_comprobante: varchar({ length: 2 }).notNull(),
    referencia: varchar({ length: 100 }).notNull(),
    hash: varchar({ length: 64 }).notNull(),
    clave_acceso: varchar({ length: 49 }),
    en_cola: boolean().default(false).notNull(),
    created_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.emisor_id],
      foreignColumns: [emisores.id],
      name: 'referencias_externas_emisor_id_fkey',
    }).onDelete('cascade'),
    unique('referencias_externas_referencia_key').on(
      table.emisor_id,
      table.ambiente,
      table.tipo_comprobante,
      table.referencia,
    ),
  ],
);
export type ReferenciasExternasSelect =
  typeof referencias_externas.$inferSelect;
export type ReferenciasExternasInsert =
  typeof referencias_externas.$inferInsert;
export type ReferenciasExternasUpdate = UpdateOf<ReferenciasExternasInsert>;

export const comprobante_detalles = pgTable(
  'comprobante_detalles',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_id: uuid().notNull(),
    producto_id: uuid(),
    codigo_principal: varchar({ length: 25 }),
    codigo_auxiliar: varchar({ length: 25 }),
    descripcion: varchar({ length: 300 }).notNull(),
    unidad_medida: varchar({ length: 50 }),
    cantidad: numeric({ precision: 18, scale: 6 }).notNull(),
    precio_unitario: numeric({ precision: 18, scale: 6 }).notNull(),
    descuento: numeric({ precision: 18, scale: 2 }).default('0'),
    precio_total_sin_impuesto: numeric({ precision: 18, scale: 2 }),
    orden: integer().default(0),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'comprobante_detalles_comprobante_id_fkey',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.producto_id],
      foreignColumns: [productos.id],
      name: 'comprobante_detalles_producto_id_fkey',
    }).onDelete('set null'),
  ],
);
export type ComprobanteDetallesSelect =
  typeof comprobante_detalles.$inferSelect;
export type ComprobanteDetallesInsert =
  typeof comprobante_detalles.$inferInsert;
export type ComprobanteDetallesUpdate = UpdateOf<ComprobanteDetallesInsert>;

export const comprobante_pagos = pgTable(
  'comprobante_pagos',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_id: uuid().notNull(),
    forma_pago: varchar({ length: 2 }).notNull(),
    total: numeric({ precision: 18, scale: 2 }).notNull(),
    plazo: integer(),
    unidad_tiempo: varchar({ length: 20 }),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'comprobante_pagos_comprobante_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type ComprobantePagosSelect = typeof comprobante_pagos.$inferSelect;
export type ComprobantePagosInsert = typeof comprobante_pagos.$inferInsert;
export type ComprobantePagosUpdate = UpdateOf<ComprobantePagosInsert>;

export const comprobante_retenciones = pgTable(
  'comprobante_retenciones',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_id: uuid().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    codigo_retencion: varchar({ length: 5 }).notNull(),
    base_imponible: numeric({ precision: 18, scale: 2 }),
    porcentaje_retener: numeric({ precision: 8, scale: 2 }),
    valor_retenido: numeric({ precision: 18, scale: 2 }),
    cod_doc_sustento: varchar({ length: 2 }),
    num_doc_sustento: varchar({ length: 20 }),
    fecha_emision_doc_sustento: localDate(),
    total_sin_impuestos: numeric({ precision: 18, scale: 2 }),
    importe_total: numeric({ precision: 18, scale: 2 }),
    pago_loc_ext: varchar({ length: 2 }).default('01'),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'comprobante_retenciones_comprobante_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type ComprobanteRetencionesSelect =
  typeof comprobante_retenciones.$inferSelect;
export type ComprobanteRetencionesInsert =
  typeof comprobante_retenciones.$inferInsert;
export type ComprobanteRetencionesUpdate =
  UpdateOf<ComprobanteRetencionesInsert>;

export const comprobante_totales = pgTable(
  'comprobante_totales',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_id: uuid().notNull(),
    codigo: varchar({ length: 2 }).notNull(),
    codigo_porcentaje: varchar({ length: 4 }).notNull(),
    descuento_adicional: numeric({ precision: 18, scale: 2 }),
    base_imponible: numeric({ precision: 18, scale: 2 }),
    tarifa: numeric({ precision: 8, scale: 2 }),
    valor: numeric({ precision: 18, scale: 2 }),
    valor_devolucion_iva: numeric({ precision: 18, scale: 2 }),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'comprobante_totales_comprobante_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type ComprobanteTotalesSelect = typeof comprobante_totales.$inferSelect;
export type ComprobanteTotalesInsert = typeof comprobante_totales.$inferInsert;
export type ComprobanteTotalesUpdate = UpdateOf<ComprobanteTotalesInsert>;

export const comprobante_xmls = pgTable(
  'comprobante_xmls',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_id: uuid().notNull(),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    xml_autorizado_path: varchar({ length: 500 }),
    xml_firmado_path: varchar({ length: 500 }),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'comprobante_xmls_comprobante_id_fkey',
    }).onDelete('cascade'),
    unique('comprobante_xmls_comprobante_id_key').on(table.comprobante_id),
  ],
);
export type ComprobanteXmlsSelect = typeof comprobante_xmls.$inferSelect;
export type ComprobanteXmlsInsert = typeof comprobante_xmls.$inferInsert;
export type ComprobanteXmlsUpdate = UpdateOf<ComprobanteXmlsInsert>;

export const detalles_adicionales = pgTable(
  'detalles_adicionales',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_detalle_id: uuid().notNull(),
    nombre: varchar({ length: 100 }).notNull(),
    valor: varchar({ length: 300 }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_detalle_id],
      foreignColumns: [comprobante_detalles.id],
      name: 'detalles_adicionales_comprobante_detalle_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type DetallesAdicionalesSelect =
  typeof detalles_adicionales.$inferSelect;
export type DetallesAdicionalesInsert =
  typeof detalles_adicionales.$inferInsert;
export type DetallesAdicionalesUpdate = UpdateOf<DetallesAdicionalesInsert>;

export const establecimientos = pgTable(
  'establecimientos',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    emisor_id: uuid().notNull(),
    codigo: varchar({ length: 3 }).notNull(),
    direccion: text().notNull(),
    estado: varchar({ length: 20 }).default('ACTIVO'),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.emisor_id],
      foreignColumns: [emisores.id],
      name: 'establecimientos_emisor_id_fkey',
    }).onDelete('cascade'),
    unique('establecimientos_emisor_id_codigo_key').on(
      table.emisor_id,
      table.codigo,
    ),
  ],
);
export type EstablecimientosSelect = typeof establecimientos.$inferSelect;
export type EstablecimientosInsert = typeof establecimientos.$inferInsert;
export type EstablecimientosUpdate = UpdateOf<EstablecimientosInsert>;

export const info_adicional = pgTable(
  'info_adicional',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_id: uuid().notNull(),
    nombre: varchar({ length: 100 }).notNull(),
    valor: varchar({ length: 300 }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'info_adicional_comprobante_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type InfoAdicionalSelect = typeof info_adicional.$inferSelect;
export type InfoAdicionalInsert = typeof info_adicional.$inferInsert;
export type InfoAdicionalUpdate = UpdateOf<InfoAdicionalInsert>;

export const motivos_nota_debito = pgTable(
  'motivos_nota_debito',
  {
    id: uuid()
      .default(sql`extensions.uuid_generate_v4()`)
      .primaryKey()
      .notNull(),
    comprobante_id: uuid().notNull(),
    razon: text().notNull(),
    valor: numeric({ precision: 18, scale: 2 }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.comprobante_id],
      foreignColumns: [comprobantes.id],
      name: 'motivos_nota_debito_comprobante_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type MotivosNotaDebitoSelect = typeof motivos_nota_debito.$inferSelect;
export type MotivosNotaDebitoInsert = typeof motivos_nota_debito.$inferInsert;
export type MotivosNotaDebitoUpdate = UpdateOf<MotivosNotaDebitoInsert>;

export const sistema_config = pgTable(
  'sistema_config',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    clave: varchar().notNull(),
    valor: text().notNull(),
    descripcion: text(),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [unique('sistema_config_clave_key').on(table.clave)],
);
export type SistemaConfigSelect = typeof sistema_config.$inferSelect;
export type SistemaConfigInsert = typeof sistema_config.$inferInsert;
export type SistemaConfigUpdate = UpdateOf<SistemaConfigInsert>;

export const tenants = pgTable('tenants', {
  id: uuid()
    .default(sql`extensions.uuid_generate_v4()`)
    .primaryKey()
    .notNull(),
  nombre: varchar({ length: 300 }).notNull(),
  plan: varchar({ length: 50 }).default('BASICO'),
  estado: varchar({ length: 20 }).default('ACTIVO'),
  created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
});
export type TenantsSelect = typeof tenants.$inferSelect;
export type TenantsInsert = typeof tenants.$inferInsert;
export type TenantsUpdate = UpdateOf<TenantsInsert>;

export const webhook_logs = pgTable(
  'webhook_logs',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    config_id: uuid(),
    evento: varchar({ length: 50 }).notNull(),
    payload: jsonb().notNull(),
    status_code: integer(),
    respuesta: text(),
    intento: integer().default(1),
    exitoso: boolean().default(false),
    error: text(),
    tiempo_respuesta_ms: integer(),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.config_id],
      foreignColumns: [webhook_configs.id],
      name: 'webhook_logs_config_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type WebhookLogsSelect = typeof webhook_logs.$inferSelect;
export type WebhookLogsInsert = typeof webhook_logs.$inferInsert;
export type WebhookLogsUpdate = UpdateOf<WebhookLogsInsert>;

export const anulacion_solicitudes = pgTable('anulacion_solicitudes', {
  id: uuid().defaultRandom().primaryKey().notNull(),
  comprobante_clave_acceso: varchar({ length: 49 }).notNull(),
  tipo_comprobante: varchar({ length: 2 }).notNull(),
  emisor_ruc: varchar({ length: 13 }).notNull(),
  receptor_identificacion: varchar({ length: 20 }).notNull(),
  estado: varchar({ length: 20 }).default('PENDIENTE').notNull(),
  motivo_solicitud: text(),
  respuesta_motivo: text(),
  respondido_at: timestamp({ withTimezone: true, mode: 'date' }),
  creado_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  actualizado_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
});
export type AnulacionSolicitudesSelect =
  typeof anulacion_solicitudes.$inferSelect;
export type AnulacionSolicitudesInsert =
  typeof anulacion_solicitudes.$inferInsert;
export type AnulacionSolicitudesUpdate = UpdateOf<AnulacionSolicitudesInsert>;

export const webhook_configs = pgTable(
  'webhook_configs',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    tenant_id: uuid(),
    emisor_id: uuid(),
    nombre: varchar({ length: 100 }).notNull(),
    url: text().notNull(),
    eventos: text()
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    secreto: varchar({ length: 100 }).notNull(),
    activo: boolean().default(true),
    reintentos_max: integer().default(3),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.emisor_id],
      foreignColumns: [emisores.id],
      name: 'webhook_configs_emisor_id_fkey',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.tenant_id],
      foreignColumns: [tenants.id],
      name: 'webhook_configs_tenant_id_fkey',
    }).onDelete('cascade'),
  ],
);
export type WebhookConfigsSelect = typeof webhook_configs.$inferSelect;
export type WebhookConfigsInsert = typeof webhook_configs.$inferInsert;
export type WebhookConfigsUpdate = UpdateOf<WebhookConfigsInsert>;

export const usuarios = pgTable(
  'usuarios',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    email: varchar({ length: 255 }).notNull(),
    password_hash: varchar({ length: 255 }).notNull(),
    rol: user_role().default('USER').$type<UserRole>().notNull(),
    tenant_id: uuid(),
    activo: boolean().default(true).notNull(),
    last_login: timestamp({ withTimezone: true, mode: 'date' }),
    created_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.tenant_id],
      foreignColumns: [tenants.id],
      name: 'usuarios_tenant_id_fkey',
    }).onDelete('set null'),
    unique('usuarios_email_key').on(table.email),
  ],
);
export type UsuariosSelect = typeof usuarios.$inferSelect;
export type UsuariosInsert = typeof usuarios.$inferInsert;
export type UsuariosUpdate = UpdateOf<UsuariosInsert>;

export const api_keys = pgTable(
  'api_keys',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    tenant_id: uuid().notNull(),
    nombre: varchar({ length: 100 }).notNull(),
    ambiente: varchar({ length: 1 }).$type<Ambiente>().notNull(),
    key_hash: varchar({ length: 64 }).notNull(),
    key_hint: varchar({ length: 20 }).notNull(),
    creado_por: uuid(),
    expira_at: timestamp({ withTimezone: true, mode: 'date' }),
    ultimo_uso_at: timestamp({ withTimezone: true, mode: 'date' }),
    revocada_at: timestamp({ withTimezone: true, mode: 'date' }),
    created_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.creado_por],
      foreignColumns: [usuarios.id],
      name: 'api_keys_creado_por_fkey',
    }).onDelete('set null'),
    foreignKey({
      columns: [table.tenant_id],
      foreignColumns: [tenants.id],
      name: 'api_keys_tenant_id_fkey',
    }).onDelete('cascade'),
    unique('api_keys_key_hash_key').on(table.key_hash),
  ],
);
export type ApiKeysSelect = typeof api_keys.$inferSelect;
export type ApiKeysInsert = typeof api_keys.$inferInsert;
export type ApiKeysUpdate = UpdateOf<ApiKeysInsert>;

export const catalogo_tarifas_impuesto = pgTable(
  'catalogo_tarifas_impuesto',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    impuesto_id: uuid().notNull(),
    codigo_porcentaje: varchar({ length: 4 }).notNull(),
    descripcion: varchar({ length: 100 }).notNull(),
    porcentaje: numeric({ precision: 5, scale: 2 }).notNull(),
    vigente_desde: localDate()
      .default(sql`CURRENT_DATE`)
      .notNull(),
    vigente_hasta: localDate(),
    activo: boolean().default(true),
    created_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
    updated_at: timestamp({ withTimezone: true, mode: 'date' }).defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.impuesto_id],
      foreignColumns: [catalogo_impuestos.id],
      name: 'catalogo_tarifas_impuesto_impuesto_id_fkey',
    }).onDelete('cascade'),
    unique(
      'catalogo_tarifas_impuesto_impuesto_id_codigo_porcentaje_vig_key',
    ).on(table.impuesto_id, table.codigo_porcentaje, table.vigente_desde),
  ],
);
export type CatalogoTarifasImpuestoSelect =
  typeof catalogo_tarifas_impuesto.$inferSelect;
export type CatalogoTarifasImpuestoInsert =
  typeof catalogo_tarifas_impuesto.$inferInsert;
export type CatalogoTarifasImpuestoUpdate =
  UpdateOf<CatalogoTarifasImpuestoInsert>;

export const invitaciones = pgTable(
  'invitaciones',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    email: varchar({ length: 255 }).notNull(),
    rol: user_role().$type<UserRole>().notNull(),
    tenant_id: uuid(),
    token_hash: varchar({ length: 64 }).notNull(),
    creado_por: uuid(),
    expira_at: timestamp({ withTimezone: true, mode: 'date' }).notNull(),
    aceptada_at: timestamp({ withTimezone: true, mode: 'date' }),
    anulada_at: timestamp({ withTimezone: true, mode: 'date' }),
    created_at: timestamp({ withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.creado_por],
      foreignColumns: [usuarios.id],
      name: 'invitaciones_creado_por_fkey',
    }).onDelete('set null'),
    foreignKey({
      columns: [table.tenant_id],
      foreignColumns: [tenants.id],
      name: 'invitaciones_tenant_id_fkey',
    }).onDelete('cascade'),
    unique('invitaciones_token_hash_key').on(table.token_hash),
  ],
);
export type InvitacionesSelect = typeof invitaciones.$inferSelect;
export type InvitacionesInsert = typeof invitaciones.$inferInsert;
export type InvitacionesUpdate = UpdateOf<InvitacionesInsert>;
