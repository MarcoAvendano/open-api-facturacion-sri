import {
  Injectable,
  Logger,
  Inject,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  claveEmisor,
  clavePuntoEmision,
} from '../../../common/cache/emision-cache.service';
import type { Cache } from 'cache-manager';
import { and, asc, count, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import {
  DatabaseService,
  type OrmTx,
} from '../../../database/database.service';
import { pgInput, pgRowCount } from '../../../database/column-types';
import {
  catalogo_retenciones,
  comprobante_detalles,
  comprobante_impuestos,
  comprobante_pagos,
  comprobante_retenciones,
  comprobante_totales,
  comprobante_xmls,
  comprobantes,
  detalles_adicionales,
  emisores,
  establecimientos,
  guia_destinatarios,
  guia_detalles,
  info_adicional,
  motivos_nota_debito,
  puntos_emision,
  secuenciales,
  sistema_config,
  type ComprobanteDetallesInsert,
  type ComprobanteDetallesSelect,
  type ComprobanteImpuestosInsert,
  type ComprobanteImpuestosSelect,
  type ComprobantePagosInsert,
  type ComprobantePagosSelect,
  type ComprobanteRetencionesInsert,
  type ComprobanteRetencionesSelect,
  type ComprobantesInsert,
  type ComprobantesSelect,
  type ComprobanteTotalesInsert,
  type ComprobanteTotalesSelect,
  type ComprobanteXmlsInsert,
  type ComprobanteXmlsSelect,
  type DetallesAdicionalesInsert,
  type DetallesAdicionalesSelect,
  type EmisoresSelect,
  type EstablecimientosSelect,
  type GuiaDestinatariosInsert,
  type GuiaDestinatariosSelect,
  type GuiaDetallesInsert,
  type GuiaDetallesSelect,
  type InfoAdicionalInsert,
  type InfoAdicionalSelect,
  type MotivosNotaDebitoInsert,
  type MotivosNotaDebitoSelect,
  type PuntosEmisionSelect,
} from '../../../database/schema';
import type { Ambiente } from '../constants';
/** Columnas de las tablas unidas: `null` si el LEFT JOIN no encuentra fila. */
type Unida<T> = { [K in keyof T]: T[K] | null };

export type ComprobanteListado = Pick<
  ComprobantesSelect,
  | 'id'
  | 'emisor_id'
  | 'clave_acceso'
  | 'tipo_comprobante'
  | 'ambiente'
  | 'fecha_emision'
  | 'secuencial'
  | 'estado'
  | 'fecha_autorizacion'
  | 'created_at'
  | 'updated_at'
> &
  Unida<{
    num_autorizacion: ComprobantesSelect['numero_autorizacion'];
    subtotal: ComprobantesSelect['total_sin_impuestos'];
    total: ComprobantesSelect['importe_total'];
    identificacion_comprador: ComprobantesSelect['receptor_identificacion'];
    razon_social_comprador: ComprobantesSelect['receptor_razon_social'];
    referencia_externa: ComprobantesSelect['id_referencia_externa'];
    ruc_emisor: EmisoresSelect['ruc'];
    razon_social_emisor: EmisoresSelect['razon_social'];
    establecimiento: EstablecimientosSelect['codigo'];
    punto_emision: PuntosEmisionSelect['codigo'];
  }> & { total_impuestos: string };

export type ComprobanteConDetalles = ComprobantesSelect &
  Pick<
    ComprobanteListado,
    | 'num_autorizacion'
    | 'subtotal'
    | 'total'
    | 'identificacion_comprador'
    | 'razon_social_comprador'
    | 'ruc_emisor'
    | 'razon_social_emisor'
    | 'establecimiento'
    | 'punto_emision'
    | 'total_impuestos'
  > &
  Unida<
    Pick<
      EmisoresSelect,
      | 'nombre_comercial'
      | 'direccion_matriz'
      | 'obligado_contabilidad'
      | 'contribuyente_especial'
      | 'agente_retencion'
      | 'contribuyente_rimpe'
    > & { direccion_establecimiento: EstablecimientosSelect['direccion'] }
  > & { xml_disponible: boolean };

export type TotalResumen = Pick<
  ComprobanteTotalesSelect,
  'codigo' | 'codigo_porcentaje' | 'base_imponible' | 'tarifa' | 'valor'
>;

export type ImpuestoResumen = Pick<
  ComprobanteImpuestosSelect,
  | 'comprobante_detalle_id'
  | 'codigo'
  | 'codigo_porcentaje'
  | 'tarifa'
  | 'base_imponible'
  | 'valor'
>;

export type PagoResumen = Pick<
  ComprobantePagosSelect,
  'forma_pago' | 'total' | 'plazo' | 'unidad_tiempo'
>;

export type DetalleResumen = Pick<
  ComprobanteDetallesSelect,
  | 'id'
  | 'codigo_principal'
  | 'codigo_auxiliar'
  | 'descripcion'
  | 'cantidad'
  | 'precio_unitario'
  | 'descuento'
> & { subtotal: ComprobanteDetallesSelect['precio_total_sin_impuesto'] };

export type InfoAdicionalResumen = Pick<
  InfoAdicionalSelect,
  'nombre' | 'valor'
>;

export type DetalleAdicionalResumen = Pick<
  DetallesAdicionalesSelect,
  'comprobante_detalle_id' | 'nombre' | 'valor'
>;

export type MotivoResumen = Pick<MotivosNotaDebitoSelect, 'razon' | 'valor'>;

export type DestinatarioConDetalles = GuiaDestinatariosSelect & {
  detalles: GuiaDetallesSelect[];
};

export type XmlPaths = Pick<
  ComprobanteXmlsSelect,
  'xml_firmado_path' | 'xml_autorizado_path'
>;

/**
 * Lo que la emisión necesita del emisor. Se guarda en Redis: no agregar el
 * certificado ni sus contraseñas.
 */
export type EmisorParaEmitir = Pick<
  EmisoresSelect,
  'id' | 'certificado_nombre'
> & { tiene_p12: boolean; tiene_password: boolean };

export type PuntoEmisionIds = {
  punto_emision_id: string;
  establecimiento_id: string;
};

/**
 * Fila a escribir: admite números en las columnas `numeric` y fechas en texto,
 * que PostgreSQL convierte (ver `pgInput`).
 */
type Entrada<I, Numeros extends keyof I, Fechas extends keyof I = never> = {
  [K in keyof I]: K extends Numeros
    ? I[K] | number
    : K extends Fechas
      ? I[K] | string
      : I[K];
};

export type ComprobanteNuevo = Entrada<
  ComprobantesInsert,
  | 'total_sin_impuestos'
  | 'total_descuento'
  | 'importe_total'
  | 'propina'
  | 'valor_modificacion',
  | 'fecha_emision'
  | 'fecha_autorizacion'
  | 'doc_modificado_fecha'
  | 'fecha_ini_transporte'
  | 'fecha_fin_transporte'
>;

export type ComprobanteCambios = Partial<ComprobanteNuevo>;

export type DetalleNuevo = Entrada<
  ComprobanteDetallesInsert,
  'cantidad' | 'precio_unitario' | 'descuento' | 'precio_total_sin_impuesto'
>;

export type ImpuestoNuevo = Entrada<
  ComprobanteImpuestosInsert,
  'tarifa' | 'base_imponible' | 'valor'
>;

export type TotalNuevo = Entrada<
  ComprobanteTotalesInsert,
  | 'descuento_adicional'
  | 'base_imponible'
  | 'tarifa'
  | 'valor'
  | 'valor_devolucion_iva'
>;

export type PagoNuevo = Entrada<ComprobantePagosInsert, 'total'>;

export type RetencionNueva = Entrada<
  ComprobanteRetencionesInsert,
  | 'base_imponible'
  | 'porcentaje_retener'
  | 'valor_retenido'
  | 'total_sin_impuestos'
  | 'importe_total',
  'fecha_emision_doc_sustento'
>;

export type MotivoNuevo = Entrada<MotivosNotaDebitoInsert, 'valor'>;

export type DestinatarioGuiaNuevo = Entrada<
  GuiaDestinatariosInsert,
  never,
  'fecha_emision_doc_sustento'
>;

export type DetalleGuiaNuevo = Entrada<GuiaDetallesInsert, 'cantidad'>;

export type XmlNuevo = Pick<
  ComprobanteXmlsInsert,
  'comprobante_id' | 'xml_firmado_path' | 'xml_autorizado_path'
>;

/**
 * Cada valor viaja tal como llega y lo convierte PostgreSQL. `undefined` se
 * omite: la columna toma su valor por defecto.
 */
function tal<Fila>(row: object): Fila {
  return Object.fromEntries(
    Object.entries(row)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, pgInput(value as string | null)]),
  ) as Fila;
}

/**
 * INSERT múltiple, en lotes que caben en el límite de parámetros de
 * PostgreSQL. Si una columna viene en alguna fila, en las demás se escribe NULL
 * y no su valor por defecto. Sin filas no escribe nada.
 */
async function enLotes<Fila, Row>(
  records: object[],
  insertar: (lote: Fila[]) => Promise<Row[]>,
): Promise<Row[]> {
  const columnas = [
    ...new Set(
      records.flatMap((record) =>
        Object.entries(record)
          .filter(([, value]) => value !== undefined)
          .map(([key]) => key),
      ),
    ),
  ];
  const porLote = Math.max(1, Math.floor(65535 / columnas.length));
  const rows: Row[] = [];
  for (let i = 0; i < records.length; i += porLote) {
    const lote = records.slice(i, i + porLote).map((record) => {
      const fila = record as Record<string, unknown>;
      return tal<Fila>(
        Object.fromEntries(columnas.map((k) => [k, fila[k] ?? null])),
      );
    });
    rows.push(...(await insertar(lote)));
  }
  return rows;
}

@Injectable()
export class SriRepositoryService {
  private readonly logger = new Logger(SriRepositoryService.name);

  // ==========================================
  // CACHE DE EMISOR — Redis distribuido
  // Migrado de Map in-memory para consistencia multi-instancia.
  // ==========================================
  private readonly CACHE_TTL_MS: number;

  constructor(
    private readonly db: DatabaseService,
    private readonly configService: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {
    this.CACHE_TTL_MS = this.configService.get<number>(
      'cache.emisorTtlMs',
      300000,
    ); // 5 min default (ms)
  }

  // ==========================================
  // EMISOR METHODS
  // ==========================================

  async findEmisorByRuc(ruc: string): Promise<EmisorParaEmitir | null> {
    // Verificar cache Redis distribuido
    const cacheKey = claveEmisor(ruc);
    const cached = await this.cacheManager.get<EmisorParaEmitir>(cacheKey);
    if (cached) {
      return cached;
    }

    // Query database
    const [emisor] = await this.db.orm
      .select({
        id: emisores.id,
        certificado_nombre: emisores.certificado_nombre,
        tiene_p12: sql<boolean>`${emisores.certificado_p12} IS NOT NULL`,
        tiene_password: sql<boolean>`COALESCE(${emisores.certificado_password_encrypted}, '') <> ''`,
      })
      .from(emisores)
      .where(and(eq(emisores.ruc, ruc), eq(emisores.estado, 'ACTIVO')));

    // Guardar en cache Redis si fue encontrado
    if (emisor) {
      // cache-manager acepta TTL en ms
      await this.cacheManager.set(cacheKey, emisor, this.CACHE_TTL_MS);
    }

    return emisor ?? null;
  }

  async findPuntoEmision(
    emisorId: string,
    establecimiento: string,
    puntoEmision: string,
  ): Promise<PuntoEmisionIds | null> {
    // Verificar cache Redis distribuido
    const cacheKey = clavePuntoEmision(emisorId, establecimiento, puntoEmision);
    const cached = await this.cacheManager.get<PuntoEmisionIds>(cacheKey);
    if (cached) {
      return cached;
    }

    // Query database
    const [result] = await this.db.orm
      .select({
        punto_emision_id: puntos_emision.id,
        establecimiento_id: establecimientos.id,
      })
      .from(puntos_emision)
      .innerJoin(
        establecimientos,
        eq(puntos_emision.establecimiento_id, establecimientos.id),
      )
      .where(
        and(
          eq(establecimientos.emisor_id, emisorId),
          eq(establecimientos.codigo, establecimiento),
          eq(puntos_emision.codigo, puntoEmision),
          eq(establecimientos.estado, 'ACTIVO'),
          eq(puntos_emision.estado, 'ACTIVO'),
        ),
      );

    // Guardar en cache Redis si fue encontrado
    if (result) {
      await this.cacheManager.set(cacheKey, result, this.CACHE_TTL_MS);
    }

    return result ?? null;
  }

  // ==========================================
  // SECUENCIAL METHODS
  // ==========================================

  /** Upsert en una sola sentencia: no hay carrera entre dos emisiones. */
  async getNextSecuencial(
    puntoEmisionId: string,
    tipoComprobante: string,
    ambiente: Ambiente,
    tx?: OrmTx,
  ): Promise<string> {
    const [row] = await (tx ?? this.db.orm)
      .insert(secuenciales)
      .values({
        punto_emision_id: puntoEmisionId,
        tipo_comprobante: tipoComprobante,
        ambiente,
        ultimo_secuencial: 1,
      })
      .onConflictDoUpdate({
        target: [
          secuenciales.punto_emision_id,
          secuenciales.tipo_comprobante,
          secuenciales.ambiente,
        ],
        set: {
          ultimo_secuencial: sql`${secuenciales.ultimo_secuencial} + 1`,
          updated_at: sql`now()`,
        },
      })
      .returning({ ultimo_secuencial: secuenciales.ultimo_secuencial });

    return String(row.ultimo_secuencial).padStart(9, '0');
  }

  // ==========================================
  // COMPROBANTE METHODS
  // ==========================================

  async createComprobante(
    data: ComprobanteNuevo,
    tx?: OrmTx,
  ): Promise<ComprobantesSelect> {
    const [row] = await (tx ?? this.db.orm)
      .insert(comprobantes)
      .values(tal<ComprobantesInsert>(data))
      .returning();
    return row;
  }

  /** `undefined` si no hay comprobante con ese id. */
  async updateComprobante(
    id: string,
    data: ComprobanteCambios,
    tx?: OrmTx,
  ): Promise<ComprobantesSelect | undefined> {
    const [row] = await (tx ?? this.db.orm)
      .update(comprobantes)
      .set({ ...tal<ComprobantesInsert>(data), updated_at: sql`now()` })
      .where(eq(comprobantes.id, id))
      .returning();
    return row;
  }

  async findComprobanteByClaveAcceso(
    claveAcceso: string,
  ): Promise<ComprobantesSelect | null> {
    const [comprobante] = await this.db.orm
      .select()
      .from(comprobantes)
      .where(eq(comprobantes.clave_acceso, claveAcceso));
    return comprobante ?? null;
  }

  /**
   * Lee el comprobante y lo bloquea hasta que termine la transacción, para que
   * dos operaciones sobre él no se crucen.
   */
  async lockComprobanteByClaveAcceso(
    claveAcceso: string,
    tx: OrmTx,
  ): Promise<ComprobantesSelect | null> {
    const [comprobante] = await tx
      .select()
      .from(comprobantes)
      .where(eq(comprobantes.clave_acceso, claveAcceso))
      .for('no key update');
    return comprobante ?? null;
  }

  async updateComprobanteByClaveAcceso(
    claveAcceso: string,
    data: ComprobanteCambios,
    tx?: OrmTx,
  ): Promise<ComprobantesSelect | null> {
    const [row] = await (tx ?? this.db.orm)
      .update(comprobantes)
      .set({ ...tal<ComprobantesInsert>(data), updated_at: sql`now()` })
      .where(eq(comprobantes.clave_acceso, claveAcceso))
      .returning();
    return row ?? null;
  }

  // ==========================================
  // FILAS DEL COMPROBANTE
  // ==========================================

  async createDetalles(
    detalles: DetalleNuevo[],
    tx?: OrmTx,
  ): Promise<ComprobanteDetallesSelect[]> {
    return enLotes(detalles, (lote: ComprobanteDetallesInsert[]) =>
      (tx ?? this.db.orm).insert(comprobante_detalles).values(lote).returning(),
    );
  }

  async createImpuestos(
    impuestos: ImpuestoNuevo[],
    tx?: OrmTx,
  ): Promise<ComprobanteImpuestosSelect[]> {
    return enLotes(impuestos, (lote: ComprobanteImpuestosInsert[]) =>
      (tx ?? this.db.orm)
        .insert(comprobante_impuestos)
        .values(lote)
        .returning(),
    );
  }

  async createTotales(
    totales: TotalNuevo[],
    tx?: OrmTx,
  ): Promise<ComprobanteTotalesSelect[]> {
    return enLotes(totales, (lote: ComprobanteTotalesInsert[]) =>
      (tx ?? this.db.orm).insert(comprobante_totales).values(lote).returning(),
    );
  }

  async createPagos(
    pagos: PagoNuevo[],
    tx?: OrmTx,
  ): Promise<ComprobantePagosSelect[]> {
    return enLotes(pagos, (lote: ComprobantePagosInsert[]) =>
      (tx ?? this.db.orm).insert(comprobante_pagos).values(lote).returning(),
    );
  }

  async createRetenciones(
    retenciones: RetencionNueva[],
    tx?: OrmTx,
  ): Promise<ComprobanteRetencionesSelect[]> {
    return enLotes(retenciones, (lote: ComprobanteRetencionesInsert[]) =>
      (tx ?? this.db.orm)
        .insert(comprobante_retenciones)
        .values(lote)
        .returning(),
    );
  }

  async createInfoAdicional(
    items: InfoAdicionalInsert[],
    tx?: OrmTx,
  ): Promise<InfoAdicionalSelect[]> {
    return enLotes(items, (lote: InfoAdicionalInsert[]) =>
      (tx ?? this.db.orm).insert(info_adicional).values(lote).returning(),
    );
  }

  async createDetallesAdicionales(
    items: DetallesAdicionalesInsert[],
    tx?: OrmTx,
  ): Promise<DetallesAdicionalesSelect[]> {
    return enLotes(items, (lote: DetallesAdicionalesInsert[]) =>
      (tx ?? this.db.orm).insert(detalles_adicionales).values(lote).returning(),
    );
  }

  async createMotivosNotaDebito(
    motivos: MotivoNuevo[],
    tx?: OrmTx,
  ): Promise<MotivosNotaDebitoSelect[]> {
    return enLotes(motivos, (lote: MotivosNotaDebitoInsert[]) =>
      (tx ?? this.db.orm).insert(motivos_nota_debito).values(lote).returning(),
    );
  }

  async createDestinatarioGuia(
    data: DestinatarioGuiaNuevo,
    tx?: OrmTx,
  ): Promise<GuiaDestinatariosSelect> {
    const [row] = await (tx ?? this.db.orm)
      .insert(guia_destinatarios)
      .values(tal<GuiaDestinatariosInsert>(data))
      .returning();
    return row;
  }

  async createDetalleGuia(
    data: DetalleGuiaNuevo,
    tx?: OrmTx,
  ): Promise<GuiaDetallesSelect> {
    const [row] = await (tx ?? this.db.orm)
      .insert(guia_detalles)
      .values(tal<GuiaDetallesInsert>(data))
      .returning();
    return row;
  }

  // ==========================================
  // XML
  // ==========================================

  /** Guarda las rutas; una ausente no borra la que ya estaba. */
  async saveXml(data: XmlNuevo, tx?: OrmTx): Promise<ComprobanteXmlsSelect> {
    const firmado = data.xml_firmado_path ?? null;
    const autorizado = data.xml_autorizado_path ?? null;
    const [row] = await (tx ?? this.db.orm)
      .insert(comprobante_xmls)
      .values({
        comprobante_id: data.comprobante_id,
        xml_firmado_path: firmado,
        xml_autorizado_path: autorizado,
      })
      .onConflictDoUpdate({
        target: comprobante_xmls.comprobante_id,
        set: {
          xml_firmado_path: sql`coalesce(${sql.param(firmado)}, ${comprobante_xmls.xml_firmado_path})`,
          xml_autorizado_path: sql`coalesce(${sql.param(autorizado)}, ${comprobante_xmls.xml_autorizado_path})`,
        },
      })
      .returning();
    return row;
  }

  // ==========================================
  // TRANSACTION HELPER
  // ==========================================

  async executeInTransaction<T>(
    callback: (tx: OrmTx) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(callback);
  }

  // ==========================================
  // QUERY METHODS
  // ==========================================

  /** Suma de los impuestos de cada comprobante, como texto (`numeric`). */
  private static totalImpuestos() {
    return sql<string>`coalesce((select sum(${comprobante_totales.valor}) from ${comprobante_totales} where ${comprobante_totales.comprobante_id} = ${comprobantes.id}), 0)`;
  }

  /**
   * Filas anteriores al cursor en el orden (created_at, id) descendente.
   *
   * El cursor guarda `createdAt` en milisegundos y la columna tiene
   * microsegundos: se compara con la fecha exacta de su fila, buscada por id
   * dentro de ese milisegundo. Si ya no existe, se usa la del cursor.
   */
  private despuesDelCursor(cursor: string) {
    let createdAt: Date;
    let id: string;
    try {
      const data = JSON.parse(
        Buffer.from(cursor, 'base64').toString('utf8'),
      ) as { createdAt?: string; id?: string } | null;
      if (!data?.createdAt || !data.id) return undefined;
      createdAt = new Date(data.createdAt);
      id = data.id;
    } catch {
      throw new BadRequestException('Cursor de paginación inválido');
    }

    // Sin codificador de Drizzle: una fecha inválida la rechaza PostgreSQL
    const desde = sql`${sql.param(createdAt)}::timestamptz`;
    const exacta = sql`(select ${comprobantes.created_at} from ${comprobantes} where ${comprobantes.created_at} >= ${desde} and ${comprobantes.created_at} < ${desde} + interval '1 millisecond' and ${comprobantes.id} = ${sql.param(id)})`;
    return sql`(${comprobantes.created_at}, ${comprobantes.id}) < (coalesce(${exacta}, ${desde}), ${sql.param(id)})`;
  }

  /**
   * Busca comprobantes con filtros y paginación
   */
  async findComprobantes(filters: {
    rucEmisor?: string;
    emisorIds?: string[];
    identificacionComprador?: string;
    tipoComprobante?: string;
    estado?: string;
    estados?: string[];
    fechaDesde?: string;
    fechaHasta?: string;
    establecimiento?: string;
    puntoEmision?: string;
    page?: number;
    limit: number;
    cursor?: string;
    ambiente?: Ambiente;
  }): Promise<{ data: ComprobanteListado[]; total: number }> {
    const where = and(
      filters.emisorIds?.length
        ? sql`${comprobantes.emisor_id} = any(${sql.param(filters.emisorIds)})`
        : filters.rucEmisor
          ? eq(emisores.ruc, filters.rucEmisor)
          : undefined,
      filters.ambiente
        ? eq(comprobantes.ambiente, filters.ambiente)
        : undefined,
      filters.identificacionComprador
        ? eq(
            comprobantes.receptor_identificacion,
            filters.identificacionComprador,
          )
        : undefined,
      filters.tipoComprobante
        ? eq(comprobantes.tipo_comprobante, filters.tipoComprobante)
        : undefined,
      filters.estados?.length
        ? sql`${comprobantes.estado} = any(${sql.param(filters.estados)})`
        : filters.estado
          ? eq(comprobantes.estado, filters.estado)
          : undefined,
      // Fechas en texto: las valida PostgreSQL
      filters.fechaDesde
        ? sql`${comprobantes.fecha_emision} >= ${pgInput(filters.fechaDesde)}`
        : undefined,
      filters.fechaHasta
        ? sql`${comprobantes.fecha_emision} <= ${pgInput(filters.fechaHasta)}`
        : undefined,
      filters.establecimiento
        ? eq(establecimientos.codigo, filters.establecimiento)
        : undefined,
      filters.puntoEmision
        ? eq(puntos_emision.codigo, filters.puntoEmision)
        : undefined,
      filters.cursor ? this.despuesDelCursor(filters.cursor) : undefined,
    );

    let total = 0;
    if (!filters.cursor) {
      const [row] = await this.db.orm
        .select({ total: count() })
        .from(comprobantes)
        .leftJoin(emisores, eq(comprobantes.emisor_id, emisores.id))
        .leftJoin(
          puntos_emision,
          eq(comprobantes.punto_emision_id, puntos_emision.id),
        )
        .leftJoin(
          establecimientos,
          eq(puntos_emision.establecimiento_id, establecimientos.id),
        )
        .where(where);
      total = row.total;
    }

    const data = await this.db.orm
      .select({
        id: comprobantes.id,
        emisor_id: comprobantes.emisor_id,
        clave_acceso: comprobantes.clave_acceso,
        tipo_comprobante: comprobantes.tipo_comprobante,
        ambiente: comprobantes.ambiente,
        fecha_emision: comprobantes.fecha_emision,
        secuencial: comprobantes.secuencial,
        estado: comprobantes.estado,
        fecha_autorizacion: comprobantes.fecha_autorizacion,
        num_autorizacion: comprobantes.numero_autorizacion,
        subtotal: comprobantes.total_sin_impuestos,
        total_impuestos: SriRepositoryService.totalImpuestos(),
        total: comprobantes.importe_total,
        identificacion_comprador: comprobantes.receptor_identificacion,
        razon_social_comprador: comprobantes.receptor_razon_social,
        referencia_externa: comprobantes.id_referencia_externa,
        ruc_emisor: emisores.ruc,
        razon_social_emisor: emisores.razon_social,
        establecimiento: establecimientos.codigo,
        punto_emision: puntos_emision.codigo,
        created_at: comprobantes.created_at,
        updated_at: comprobantes.updated_at,
      })
      .from(comprobantes)
      .leftJoin(emisores, eq(comprobantes.emisor_id, emisores.id))
      .leftJoin(
        puntos_emision,
        eq(comprobantes.punto_emision_id, puntos_emision.id),
      )
      .leftJoin(
        establecimientos,
        eq(puntos_emision.establecimiento_id, establecimientos.id),
      )
      .where(where)
      .orderBy(desc(comprobantes.created_at), desc(comprobantes.id))
      // limit + 1 para determinar si hay más páginas
      .limit(pgRowCount(filters.limit + 1))
      // El cursor ya marca dónde seguir
      .offset(
        pgRowCount(
          filters.cursor ? 0 : ((filters.page ?? 1) - 1) * filters.limit,
        ),
      );

    return { data, total };
  }

  /**
   * Busca un comprobante por clave de acceso con info de XML disponible
   */
  async findComprobanteConDetalles(
    claveAcceso: string,
  ): Promise<ComprobanteConDetalles | null> {
    const [comprobante] = await this.db.orm
      .select({
        ...getTableColumns(comprobantes),
        ruc_emisor: emisores.ruc,
        razon_social_emisor: emisores.razon_social,
        nombre_comercial: emisores.nombre_comercial,
        direccion_matriz: emisores.direccion_matriz,
        obligado_contabilidad: emisores.obligado_contabilidad,
        contribuyente_especial: emisores.contribuyente_especial,
        agente_retencion: emisores.agente_retencion,
        contribuyente_rimpe: emisores.contribuyente_rimpe,
        establecimiento: establecimientos.codigo,
        direccion_establecimiento: establecimientos.direccion,
        punto_emision: puntos_emision.codigo,
        subtotal: comprobantes.total_sin_impuestos,
        total_impuestos: SriRepositoryService.totalImpuestos(),
        total: comprobantes.importe_total,
        identificacion_comprador: comprobantes.receptor_identificacion,
        razon_social_comprador: comprobantes.receptor_razon_social,
        num_autorizacion: comprobantes.numero_autorizacion,
        xml_disponible: sql<boolean>`${comprobante_xmls.id} is not null`,
      })
      .from(comprobantes)
      .leftJoin(
        comprobante_xmls,
        eq(comprobantes.id, comprobante_xmls.comprobante_id),
      )
      .leftJoin(emisores, eq(comprobantes.emisor_id, emisores.id))
      .leftJoin(
        puntos_emision,
        eq(comprobantes.punto_emision_id, puntos_emision.id),
      )
      .leftJoin(
        establecimientos,
        eq(puntos_emision.establecimiento_id, establecimientos.id),
      )
      .where(eq(comprobantes.clave_acceso, claveAcceso));
    return comprobante ?? null;
  }

  /**
   * Obtiene los totales (impuestos agrupados) de un comprobante
   */
  async findTotalesByComprobanteId(
    comprobanteId: string,
  ): Promise<TotalResumen[]> {
    return this.db.orm
      .select({
        codigo: comprobante_totales.codigo,
        codigo_porcentaje: comprobante_totales.codigo_porcentaje,
        base_imponible: comprobante_totales.base_imponible,
        tarifa: comprobante_totales.tarifa,
        valor: comprobante_totales.valor,
      })
      .from(comprobante_totales)
      .where(eq(comprobante_totales.comprobante_id, comprobanteId))
      .orderBy(
        asc(comprobante_totales.codigo),
        asc(comprobante_totales.codigo_porcentaje),
      );
  }

  /**
   * Obtiene los impuestos de los detalles de un comprobante
   */
  async findImpuestosByComprobanteId(
    comprobanteId: string,
  ): Promise<ImpuestoResumen[]> {
    return this.db.orm
      .select({
        comprobante_detalle_id: comprobante_impuestos.comprobante_detalle_id,
        codigo: comprobante_impuestos.codigo,
        codigo_porcentaje: comprobante_impuestos.codigo_porcentaje,
        tarifa: comprobante_impuestos.tarifa,
        base_imponible: comprobante_impuestos.base_imponible,
        valor: comprobante_impuestos.valor,
      })
      .from(comprobante_impuestos)
      .innerJoin(
        comprobante_detalles,
        eq(
          comprobante_impuestos.comprobante_detalle_id,
          comprobante_detalles.id,
        ),
      )
      .where(eq(comprobante_detalles.comprobante_id, comprobanteId))
      .orderBy(asc(comprobante_detalles.id), asc(comprobante_impuestos.codigo));
  }

  /**
   * Obtiene los pagos de un comprobante
   */
  async findPagosByComprobanteId(
    comprobanteId: string,
  ): Promise<PagoResumen[]> {
    return this.db.orm
      .select({
        forma_pago: comprobante_pagos.forma_pago,
        total: comprobante_pagos.total,
        plazo: comprobante_pagos.plazo,
        unidad_tiempo: comprobante_pagos.unidad_tiempo,
      })
      .from(comprobante_pagos)
      .where(eq(comprobante_pagos.comprobante_id, comprobanteId))
      .orderBy(asc(comprobante_pagos.id));
  }

  /**
   * Obtiene los detalles de un comprobante
   */
  async findDetallesByComprobanteId(
    comprobanteId: string,
  ): Promise<DetalleResumen[]> {
    return this.db.orm
      .select({
        id: comprobante_detalles.id,
        codigo_principal: comprobante_detalles.codigo_principal,
        codigo_auxiliar: comprobante_detalles.codigo_auxiliar,
        descripcion: comprobante_detalles.descripcion,
        cantidad: comprobante_detalles.cantidad,
        precio_unitario: comprobante_detalles.precio_unitario,
        descuento: comprobante_detalles.descuento,
        subtotal: comprobante_detalles.precio_total_sin_impuesto,
      })
      .from(comprobante_detalles)
      .where(eq(comprobante_detalles.comprobante_id, comprobanteId))
      .orderBy(asc(comprobante_detalles.id));
  }

  /**
   * Obtiene la info adicional de un comprobante
   * Retorna array vacío si la tabla no existe o no hay datos
   */
  async findInfoAdicionalByComprobanteId(
    comprobanteId: string,
  ): Promise<InfoAdicionalResumen[]> {
    try {
      return await this.db.orm
        .select({ nombre: info_adicional.nombre, valor: info_adicional.valor })
        .from(info_adicional)
        .where(eq(info_adicional.comprobante_id, comprobanteId));
    } catch (error: unknown) {
      // Only suppress "table does not exist" (42P01) but log it; re-throw everything else
      const dbError = error as { code?: string; message?: string };
      if (dbError.code === '42P01') {
        this.logger.warn(
          `La tabla 'info_adicional' no existe. Retornando array vacío. Detalle: ${dbError.message || String(error)}`,
        );
        return [];
      }
      throw error;
    }
  }

  /**
   * Obtiene los detalles adicionales de las líneas de un comprobante
   */
  async findDetallesAdicionalesByComprobanteId(
    comprobanteId: string,
  ): Promise<DetalleAdicionalResumen[]> {
    return this.db.orm
      .select({
        comprobante_detalle_id: detalles_adicionales.comprobante_detalle_id,
        nombre: detalles_adicionales.nombre,
        valor: detalles_adicionales.valor,
      })
      .from(detalles_adicionales)
      .innerJoin(
        comprobante_detalles,
        eq(
          detalles_adicionales.comprobante_detalle_id,
          comprobante_detalles.id,
        ),
      )
      .where(eq(comprobante_detalles.comprobante_id, comprobanteId))
      .orderBy(asc(detalles_adicionales.id));
  }

  /**
   * Obtiene los motivos (razón y valor) de una nota de débito
   */
  async findMotivosByComprobanteId(
    comprobanteId: string,
  ): Promise<MotivoResumen[]> {
    return this.db.orm
      .select({
        razon: motivos_nota_debito.razon,
        valor: motivos_nota_debito.valor,
      })
      .from(motivos_nota_debito)
      .where(eq(motivos_nota_debito.comprobante_id, comprobanteId))
      .orderBy(asc(motivos_nota_debito.id));
  }

  /**
   * Obtiene las retenciones de un comprobante de retención
   */
  async findRetencionesByComprobanteId(
    comprobanteId: string,
  ): Promise<ComprobanteRetencionesSelect[]> {
    return this.db.orm
      .select()
      .from(comprobante_retenciones)
      .where(eq(comprobante_retenciones.comprobante_id, comprobanteId))
      .orderBy(asc(comprobante_retenciones.id));
  }

  /**
   * Obtiene los destinatarios de una guía de remisión, cada uno con sus ítems
   */
  async findDestinatariosByComprobanteId(
    comprobanteId: string,
  ): Promise<DestinatarioConDetalles[]> {
    const destinatarios = await this.db.orm
      .select()
      .from(guia_destinatarios)
      .where(eq(guia_destinatarios.comprobante_id, comprobanteId))
      .orderBy(asc(guia_destinatarios.created_at), asc(guia_destinatarios.id));
    const detalles = await this.db.orm
      .select(getTableColumns(guia_detalles))
      .from(guia_detalles)
      .innerJoin(
        guia_destinatarios,
        eq(guia_detalles.destinatario_id, guia_destinatarios.id),
      )
      .where(eq(guia_destinatarios.comprobante_id, comprobanteId))
      .orderBy(asc(guia_detalles.created_at), asc(guia_detalles.id));
    return destinatarios.map((destinatario) => ({
      ...destinatario,
      detalles: detalles.filter((d) => d.destinatario_id === destinatario.id),
    }));
  }

  /**
   * Obtiene el path del XML autorizado de un comprobante
   */
  async findXmlAutorizado(comprobanteId: string): Promise<string | null> {
    const xml = await this.findXmlByComprobanteId(comprobanteId);
    return xml?.xml_autorizado_path || null;
  }

  /**
   * Obtiene el path del XML firmado de un comprobante
   */
  async findXmlFirmado(comprobanteId: string): Promise<string | null> {
    const xml = await this.findXmlByComprobanteId(comprobanteId);
    return xml?.xml_firmado_path || null;
  }

  /**
   * Obtiene el registro completo de XMLs de un comprobante
   */
  async findXmlByComprobanteId(
    comprobanteId: string,
  ): Promise<XmlPaths | null> {
    const [xml] = await this.db.orm
      .select({
        xml_firmado_path: comprobante_xmls.xml_firmado_path,
        xml_autorizado_path: comprobante_xmls.xml_autorizado_path,
      })
      .from(comprobante_xmls)
      .where(eq(comprobante_xmls.comprobante_id, comprobanteId));
    return xml ?? null;
  }

  // ==========================================
  // LECTURAS DE LOS SERVICIOS
  // ==========================================

  async findProveedorRuc(): Promise<string | null> {
    const [row] = await this.db.orm
      .select({ valor: sistema_config.valor })
      .from(sistema_config)
      .where(eq(sistema_config.clave, 'PROVEEDOR_RUC'));
    return row?.valor ?? null;
  }

  /** Si el comprobante retiene algún código activo de tipo ISD. */
  async existsRetencionIsd(
    comprobanteId: string,
    tx?: OrmTx,
  ): Promise<boolean> {
    const rows = await (tx ?? this.db.orm)
      .select({ id: comprobante_retenciones.id })
      .from(comprobante_retenciones)
      .innerJoin(
        catalogo_retenciones,
        eq(comprobante_retenciones.codigo, catalogo_retenciones.codigo),
      )
      .where(
        and(
          eq(comprobante_retenciones.comprobante_id, comprobanteId),
          eq(catalogo_retenciones.tipo, 'ISD'),
          eq(catalogo_retenciones.activo, true),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }
}
