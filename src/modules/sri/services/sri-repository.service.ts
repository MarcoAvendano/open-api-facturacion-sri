import {
  Injectable,
  Logger,
  Inject,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { and, asc, count, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../../database';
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
  emisores,
  establecimientos,
  info_adicional,
  puntos_emision,
  sistema_config,
  type ComprobanteDetallesSelect,
  type ComprobanteImpuestosSelect,
  type ComprobantePagosSelect,
  type ComprobantesSelect,
  type ComprobanteTotalesSelect,
  type ComprobanteXmlsSelect,
  type EmisoresSelect,
  type EstablecimientosSelect,
  type InfoAdicionalSelect,
  type PuntosEmisionSelect,
} from '../../../database/schema';
import {
  ComprobanteRecord,
  DetalleRecord,
  ImpuestoRecord,
  TotalRecord,
  PagoRecord,
  RetencionRecord,
  ImpuestoDocSustentoRecord,
  XmlRecord,
  InfoAdicionalRecord,
  DetalleAdicionalRecord,
  DestinatarioGuiaRecord,
  DetalleGuiaRecord,
  MotivoNotaDebitoRecord,
} from '../interfaces/repository.interface';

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

export type XmlPaths = Pick<
  ComprobanteXmlsSelect,
  'xml_firmado_path' | 'xml_autorizado_path'
>;

export type PuntoEmisionIds = {
  punto_emision_id: string;
  establecimiento_id: string;
};

@Injectable()
export class SriRepositoryService {
  private readonly logger = new Logger(SriRepositoryService.name);

  // ==========================================
  // CACHE DE EMISOR — Redis distribuido
  // Migrado de Map in-memory para consistencia multi-instancia.
  // ==========================================
  private readonly CACHE_TTL_MS: number;

  // Whitelist de tablas permitidas para bulkInsert
  private static readonly ALLOWED_TABLES = new Set([
    'comprobantes',
    'comprobante_detalles',
    'comprobante_impuestos',
    'comprobante_totales',
    'comprobante_pagos',
    'comprobante_retenciones',
    'impuestos_doc_sustento',
    'comprobante_xmls',
    'info_adicional',
    'detalles_adicionales',
    'destinatarios_guia',
    'detalles_guia',
    'motivos_nota_debito',
  ]);

  // Regex para validar identificadores SQL
  private static readonly SAFE_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

  /**
   * Helper: Bulk INSERT multi-row to reduce N+1 queries to 1 query.
   * Computes the union of all defined keys across all records to handle
   * optional fields that may only appear in some records.
   * Identifiers sanitized against SQL injection.
   */
  private async bulkInsert<T extends Record<string, any>>(
    table: string,
    records: T[],
    client?: PoolClient,
  ): Promise<T[]> {
    if (records.length === 0) return [];

    // Validar tabla contra whitelist
    if (!SriRepositoryService.ALLOWED_TABLES.has(table)) {
      throw new Error(
        `Tabla no permitida para bulkInsert: "${table}". Solo se permiten tablas del catálogo SRI.`,
      );
    }

    const queryFn = client
      ? client.query.bind(client)
      : this.db.query.bind(this.db);

    // Union of all defined keys across all records
    const allKeys = new Set<string>();
    for (const rec of records) {
      for (const k of Object.keys(rec)) {
        if (rec[k] !== undefined) allKeys.add(k);
      }
    }
    const keys = Array.from(allKeys);

    // Validar cada columna contra el regex
    for (const k of keys) {
      if (!SriRepositoryService.SAFE_IDENTIFIER.test(k)) {
        throw new Error(
          `Nombre de columna no válido: "${k}". Solo se permiten letras, números y guión bajo.`,
        );
      }
    }

    const columns = keys.join(', ');

    const MAX_PG_PARAMS = 65535;
    const MAX_ROWS = Math.max(1, Math.floor(MAX_PG_PARAMS / keys.length));
    const allResults: T[] = [];

    for (let i = 0; i < records.length; i += MAX_ROWS) {
      const batch = records.slice(i, i + MAX_ROWS);
      const values: any[] = [];
      const rowPlaceholders: string[] = [];

      for (let j = 0; j < batch.length; j++) {
        const rowValues = keys.map((k) => batch[j][k] ?? null);
        const base = j * keys.length;
        const placeholders = keys
          .map((_, kIndex) => `$${base + kIndex + 1}`)
          .join(', ');
        rowPlaceholders.push(`(${placeholders})`);
        values.push(...rowValues);
      }

      const result = await queryFn(
        `INSERT INTO ${table} (${columns}) VALUES ${rowPlaceholders.join(', ')} RETURNING *`,
        values,
      );
      allResults.push(...result.rows);
    }

    return allResults;
  }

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

  async findEmisorByRuc(ruc: string): Promise<EmisoresSelect | null> {
    // Verificar cache Redis distribuido
    const cacheKey = `emisor:ruc:${ruc}`;
    const cached = await this.cacheManager.get<EmisoresSelect>(cacheKey);
    if (cached) {
      return cached;
    }

    // Query database
    const [emisor] = await this.db.orm
      .select()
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
    const cacheKey = `punto-emision:${emisorId}:${establecimiento}:${puntoEmision}`;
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

  async getNextSecuencial(
    puntoEmisionId: string,
    tipoComprobante: string,
    client?: PoolClient,
  ): Promise<string> {
    const queryFn = client
      ? client.query.bind(client)
      : this.db.query.bind(this.db);

    // Atomic upsert: INSERT or UPDATE in a single query to prevent race conditions
    const result = await queryFn(
      `INSERT INTO secuenciales (punto_emision_id, tipo_comprobante, ultimo_secuencial)
       VALUES ($1, $2, 1)
       ON CONFLICT (punto_emision_id, tipo_comprobante) 
       DO UPDATE SET ultimo_secuencial = secuenciales.ultimo_secuencial + 1, updated_at = NOW()
       RETURNING ultimo_secuencial`,
      [puntoEmisionId, tipoComprobante],
    );

    return String(result.rows[0].ultimo_secuencial).padStart(9, '0');
  }

  // ==========================================
  // COMPROBANTE METHODS
  // ==========================================

  async createComprobante(
    data: ComprobanteRecord,
    client?: PoolClient,
  ): Promise<ComprobanteRecord> {
    const queryFn = client
      ? client.query.bind(client)
      : this.db.query.bind(this.db);

    const keys = Object.keys(data).filter((k) => data[k] !== undefined);

    // Validar columnas
    for (const k of keys) {
      if (!SriRepositoryService.SAFE_IDENTIFIER.test(k)) {
        throw new Error(`Nombre de columna no válido: "${k}"`);
      }
    }

    const values = keys.map((k) => data[k]);
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
    const columns = keys.join(', ');

    const result = await queryFn(
      `INSERT INTO comprobantes (${columns}) VALUES (${placeholders}) RETURNING *`,
      values,
    );

    return result.rows[0];
  }

  async updateComprobante(
    id: string,
    data: Partial<ComprobanteRecord>,
    client?: PoolClient,
  ): Promise<ComprobanteRecord> {
    const queryFn = client
      ? client.query.bind(client)
      : this.db.query.bind(this.db);

    const keys = Object.keys(data).filter((k) => data[k] !== undefined);

    // Validar columnas
    for (const k of keys) {
      if (!SriRepositoryService.SAFE_IDENTIFIER.test(k)) {
        throw new Error(`Nombre de columna no válido: "${k}"`);
      }
    }

    const values = keys.map((k) => data[k]);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');

    const result = await queryFn(
      `UPDATE comprobantes SET ${setClause}, updated_at = NOW() WHERE id = $${keys.length + 1} RETURNING *`,
      [...values, id],
    );

    return result.rows[0];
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

  async updateComprobanteByClaveAcceso(
    claveAcceso: string,
    data: Partial<ComprobanteRecord>,
  ): Promise<ComprobanteRecord | null> {
    const keys = Object.keys(data).filter((k) => data[k] !== undefined);
    for (const k of keys) {
      if (!SriRepositoryService.SAFE_IDENTIFIER.test(k)) {
        throw new Error(`Nombre de columna no válido: "${k}"`);
      }
    }
    const values = keys.map((k) => data[k]);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
    const result = await this.db.query(
      `UPDATE comprobantes SET ${setClause}, updated_at = NOW() WHERE clave_acceso = $${keys.length + 1} RETURNING *`,
      [...values, claveAcceso],
    );
    return result.rows.length > 0 ? result.rows[0] : null;
  }

  // ==========================================
  // DETALLES METHODS
  // ==========================================

  async createDetalles(
    detalles: DetalleRecord[],
    client?: PoolClient,
  ): Promise<DetalleRecord[]> {
    return this.bulkInsert('comprobante_detalles', detalles, client);
  }

  // ==========================================
  // IMPUESTOS METHODS
  // ==========================================

  async createImpuestos(
    impuestos: ImpuestoRecord[],
    client?: PoolClient,
  ): Promise<ImpuestoRecord[]> {
    return this.bulkInsert('comprobante_impuestos', impuestos, client);
  }

  // ==========================================
  // TOTALES METHODS
  // ==========================================

  async createTotales(
    totales: TotalRecord[],
    client?: PoolClient,
  ): Promise<TotalRecord[]> {
    return this.bulkInsert('comprobante_totales', totales, client);
  }

  // ==========================================
  // PAGOS METHODS
  // ==========================================

  async createPagos(
    pagos: PagoRecord[],
    client?: PoolClient,
  ): Promise<PagoRecord[]> {
    return this.bulkInsert('comprobante_pagos', pagos, client);
  }

  // ==========================================
  // RETENCIONES METHODS
  // ==========================================

  async createRetenciones(
    retenciones: RetencionRecord[],
    client?: PoolClient,
  ): Promise<RetencionRecord[]> {
    return this.bulkInsert('comprobante_retenciones', retenciones, client);
  }

  async createImpuestosDocSustento(
    impuestos: ImpuestoDocSustentoRecord[],
    client?: PoolClient,
  ): Promise<ImpuestoDocSustentoRecord[]> {
    return this.bulkInsert('impuestos_doc_sustento', impuestos, client);
  }

  // ==========================================
  // XML METHODS
  // ==========================================

  async saveXml(data: XmlRecord, client?: PoolClient): Promise<XmlRecord> {
    const queryFn = client
      ? client.query.bind(client)
      : this.db.query.bind(this.db);

    const result = await queryFn(
      `INSERT INTO comprobante_xmls (comprobante_id, xml_firmado_path, xml_autorizado_path)
       VALUES ($1, $2, $3)
       ON CONFLICT (comprobante_id) DO UPDATE SET
         xml_firmado_path = COALESCE($2, comprobante_xmls.xml_firmado_path),
         xml_autorizado_path = COALESCE($3, comprobante_xmls.xml_autorizado_path)
       RETURNING *`,
      [data.comprobante_id, data.xml_firmado_path, data.xml_autorizado_path],
    );
    return result.rows[0];
  }

  // ==========================================
  // INFO ADICIONAL METHODS
  // ==========================================

  async createInfoAdicional(
    items: InfoAdicionalRecord[],
    client?: PoolClient,
  ): Promise<InfoAdicionalRecord[]> {
    return this.bulkInsert('info_adicional', items, client);
  }

  async createDetallesAdicionales(
    items: DetalleAdicionalRecord[],
    client?: PoolClient,
  ): Promise<DetalleAdicionalRecord[]> {
    return this.bulkInsert('detalles_adicionales', items, client);
  }

  // ==========================================
  // GUIA REMISION METHODS
  // ==========================================

  async createDestinatariosGuia(
    destinatarios: DestinatarioGuiaRecord[],
    client?: PoolClient,
  ): Promise<DestinatarioGuiaRecord[]> {
    return this.bulkInsert('destinatarios_guia', destinatarios, client);
  }

  async createDetallesGuia(
    detalles: DetalleGuiaRecord[],
    client?: PoolClient,
  ): Promise<DetalleGuiaRecord[]> {
    return this.bulkInsert('detalles_guia', detalles, client);
  }

  // ==========================================
  // NOTA DEBITO METHODS
  // ==========================================

  async createMotivosNotaDebito(
    motivos: MotivoNotaDebitoRecord[],
    client?: PoolClient,
  ): Promise<MotivoNotaDebitoRecord[]> {
    return this.bulkInsert('motivos_nota_debito', motivos, client);
  }

  // ==========================================
  // TRANSACTION HELPER
  // ==========================================

  async executeInTransaction<T>(
    callback: (client: PoolClient) => Promise<T>,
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
  }): Promise<{ data: ComprobanteListado[]; total: number }> {
    const where = and(
      filters.emisorIds?.length
        ? sql`${comprobantes.emisor_id} = any(${sql.param(filters.emisorIds)})`
        : filters.rucEmisor
          ? eq(emisores.ruc, filters.rucEmisor)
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
      // Keyset: limit + 1 para determinar si hay más páginas
      .limit(pgRowCount(filters.limit + 1));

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
  async existsRetencionIsd(comprobanteId: string): Promise<boolean> {
    const rows = await this.db.orm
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
