import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { EmisionCacheService } from '../../common/cache/emision-cache.service';
import { pgInput, pgRowCount } from '../../database/column-types';
import { DatabaseService } from '../../database/database.service';
import {
  emisores,
  tenants,
  type EmisoresInsert,
  type EmisoresSelect,
  type EmisoresUpdate,
} from '../../database/schema';

/** Lo que se puede mostrar de un emisor: sin P12, contraseñas ni logo. */
const columnasPublicas = {
  id: emisores.id,
  ruc: emisores.ruc,
  razon_social: emisores.razon_social,
  nombre_comercial: emisores.nombre_comercial,
  direccion_matriz: emisores.direccion_matriz,
  obligado_contabilidad: emisores.obligado_contabilidad,
  contribuyente_especial: emisores.contribuyente_especial,
  agente_retencion: emisores.agente_retencion,
  contribuyente_rimpe: emisores.contribuyente_rimpe,
  ambiente: emisores.ambiente,
  estado: emisores.estado,
  tenant_id: emisores.tenant_id,
  tiene_certificado: sql<boolean>`${emisores.certificado_p12} IS NOT NULL`,
  certificado_valido_hasta: emisores.certificado_valido_hasta,
  certificado_sujeto: emisores.certificado_sujeto,
  tiene_logo: sql<boolean>`${emisores.logo} IS NOT NULL`,
  created_at: emisores.created_at,
  updated_at: emisores.updated_at,
};

export type EmisorPublico = Pick<
  EmisoresSelect,
  Exclude<keyof typeof columnasPublicas, 'tiene_certificado' | 'tiene_logo'>
> & { tiene_certificado: boolean; tiene_logo: boolean };

const sinCertificado = {
  certificado_p12: null,
  certificado_password: null,
  certificado_password_encrypted: null,
  certificado_valido_hasta: null,
  certificado_sujeto: null,
  certificado_updated_at: null,
} satisfies EmisoresUpdate;

/**
 * La fecha sale de un certificado ajeno y puede ser inválida: se envía tal cual
 * para que la rechace PostgreSQL, en vez de fallar al serializarla en Drizzle.
 */
const fechaDeCertificado = (fecha: Date | null) => pgInput<Date>(fecha);

type PageFilters = { limit: number; estado: string; cursor?: string };

/** Filas sobre las que se actúa: todas, o solo las de un tenant. */
export type AlcanceEmisores = 'todos' | { tenantId: string | null };

/** `tenantId: null` no coincide con ninguna fila. */
const delAlcance = (alcance: AlcanceEmisores) =>
  alcance === 'todos'
    ? undefined
    : eq(emisores.tenant_id, sql`${alcance.tenantId}`);

type CertificadoVinculado = Pick<
  EmisoresSelect,
  | 'certificado_nombre'
  | 'certificado_password_encrypted'
  | 'certificado_valido_hasta'
  | 'certificado_sujeto'
  | 'certificado_p12'
>;

@Injectable()
export class EmisoresRepository {
  constructor(
    private readonly db: DatabaseService,
    private readonly emisionCache: EmisionCacheService,
  ) {}

  private selectPublico() {
    return this.db.orm.select(columnasPublicas).from(emisores);
  }

  /** Página ordenada por id, sin restringir a un tenant salvo que se indique. */
  async findPage(
    filters: PageFilters & { tenantId?: string },
  ): Promise<EmisorPublico[]> {
    return this.selectPublico()
      .where(
        and(
          eq(emisores.estado, filters.estado),
          filters.tenantId
            ? eq(emisores.tenant_id, filters.tenantId)
            : undefined,
          filters.cursor ? gt(emisores.id, filters.cursor) : undefined,
        ),
      )
      .orderBy(asc(emisores.id))
      .limit(pgRowCount(filters.limit));
  }

  /** La condición de tenant es fija: sin tenant no devuelve nada. */
  async findPageByTenant(
    tenantId: string,
    filters: PageFilters,
  ): Promise<EmisorPublico[]> {
    return this.selectPublico()
      .where(
        and(
          eq(emisores.tenant_id, tenantId),
          eq(emisores.estado, filters.estado),
          filters.cursor ? gt(emisores.id, filters.cursor) : undefined,
        ),
      )
      .orderBy(asc(emisores.id))
      .limit(pgRowCount(filters.limit));
  }

  async findActivosByTenant(tenantId: string): Promise<EmisorPublico[]> {
    return this.selectPublico().where(
      and(eq(emisores.tenant_id, tenantId), eq(emisores.estado, 'ACTIVO')),
    );
  }

  async findById(id: string): Promise<EmisorPublico | undefined> {
    const rows = await this.selectPublico().where(eq(emisores.id, id));
    return rows[0];
  }

  async findByRuc(ruc: string): Promise<EmisorPublico | undefined> {
    const rows = await this.selectPublico().where(eq(emisores.ruc, ruc));
    return rows[0];
  }

  /** Los bytes del logo: solo para descargarlo y para el RIDE. */
  async findLogo(
    id: string,
  ): Promise<Pick<EmisoresSelect, 'logo' | 'logo_tipo'> | undefined> {
    const rows = await this.db.orm
      .select({ logo: emisores.logo, logo_tipo: emisores.logo_tipo })
      .from(emisores)
      .where(eq(emisores.id, id));
    return rows[0];
  }

  async create(data: EmisoresInsert): Promise<Pick<EmisoresSelect, 'id'>> {
    const [emisor] = await this.db.orm
      .insert(emisores)
      .values(data)
      .returning({ id: emisores.id });
    return emisor;
  }

  async update(id: string, changes: EmisoresUpdate): Promise<void> {
    await this.actualizar(eq(emisores.id, id), changes);
  }

  /**
   * Asigna el tenant y aplica los cambios en una sola sentencia condicional.
   * No escribe nada si el emisor es de otro tenant o el tenant no está activo.
   */
  async asignarTenant(
    id: string,
    tenantId: string,
    changes: EmisoresUpdate,
  ): Promise<boolean> {
    const activo = this.db.orm
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.estado, 'ACTIVO')));

    const filas = await this.actualizar(
      and(
        eq(emisores.id, id),
        or(isNull(emisores.tenant_id), eq(emisores.tenant_id, tenantId)),
        exists(activo),
      )!,
      { ...changes, tenant_id: tenantId },
    );
    return filas > 0;
  }

  private async actualizar(
    filtro: SQL,
    changes: EmisoresUpdate,
  ): Promise<number> {
    const rows = await this.db.orm
      .update(emisores)
      .set({ ...changes, updated_at: sql`now()` })
      .where(filtro)
      .returning({ ruc: emisores.ruc });
    await this.olvidarEnCache(rows);
    return rows.length;
  }

  /** Guarda el P12 subido por emisor; anula la contraseña en texto plano. */
  async saveCertificado(
    id: string,
    certificado: Pick<
      EmisoresSelect,
      | 'certificado_p12'
      | 'certificado_password_encrypted'
      | 'certificado_valido_hasta'
      | 'certificado_sujeto'
    >,
  ): Promise<void> {
    const rows = await this.db.orm
      .update(emisores)
      .set({
        ...certificado,
        certificado_valido_hasta: fechaDeCertificado(
          certificado.certificado_valido_hasta,
        ),
        certificado_password: null,
        certificado_updated_at: sql`now()`,
        updated_at: sql`now()`,
      })
      .where(eq(emisores.id, id))
      .returning({ ruc: emisores.ruc });
    await this.olvidarEnCache(rows);
  }

  /** No borra `certificado_nombre`. */
  async clearCertificado(id: string): Promise<void> {
    await this.update(id, sinCertificado);
  }

  async clearCertificadoByNombre(
    nombre: string,
    alcance: AlcanceEmisores,
  ): Promise<Pick<EmisoresSelect, 'id' | 'ruc' | 'tenant_id'>[]> {
    const rows = await this.db.orm
      .update(emisores)
      .set({
        ...sinCertificado,
        certificado_nombre: null,
        updated_at: sql`now()`,
      })
      .where(and(eq(emisores.certificado_nombre, nombre), delAlcance(alcance)))
      .returning({
        id: emisores.id,
        ruc: emisores.ruc,
        tenant_id: emisores.tenant_id,
      });
    await this.olvidarEnCache(rows);
    return rows;
  }

  async findResumenByCertificado(
    nombre: string,
    alcance: AlcanceEmisores,
  ): Promise<
    | Pick<
        EmisoresSelect,
        | 'ruc'
        | 'razon_social'
        | 'certificado_valido_hasta'
        | 'certificado_sujeto'
      >
    | undefined
  > {
    const rows = await this.db.orm
      .select({
        ruc: emisores.ruc,
        razon_social: emisores.razon_social,
        certificado_valido_hasta: emisores.certificado_valido_hasta,
        certificado_sujeto: emisores.certificado_sujeto,
      })
      .from(emisores)
      .where(and(eq(emisores.certificado_nombre, nombre), delAlcance(alcance)))
      .limit(1);
    return rows[0];
  }

  async isCertificadoReferenciado(
    nombre: string,
    alcance: AlcanceEmisores,
  ): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: emisores.id })
      .from(emisores)
      .where(and(eq(emisores.certificado_nombre, nombre), delAlcance(alcance)))
      .limit(1);
    return rows.length > 0;
  }

  async findCertificadoNombresByTenant(tenantId: string): Promise<string[]> {
    const rows = await this.db.orm
      .select({ nombre: emisores.certificado_nombre })
      .from(emisores)
      .where(
        and(
          eq(emisores.tenant_id, tenantId),
          isNotNull(emisores.certificado_nombre),
        ),
      );
    return rows.map((row) => row.nombre!);
  }

  /** Vincula al emisor indicado el certificado guardado en disco y en la base. */
  async linkCertificado(
    id: string,
    certificado: CertificadoVinculado,
  ): Promise<string[]> {
    return this.vincular(eq(emisores.id, id), certificado);
  }

  /** Vincula el certificado a todos los emisores del RUC, de cualquier tenant. */
  async linkCertificadoByRuc(
    ruc: string,
    certificado: CertificadoVinculado,
  ): Promise<string[]> {
    return this.vincular(eq(emisores.ruc, ruc), certificado);
  }

  /**
   * Devuelve los nombres reemplazados. Los lee bloqueando las filas en la misma
   * sentencia: dos subidas simultáneas no pueden informar el mismo.
   */
  private async vincular(
    filtro: SQL,
    certificado: CertificadoVinculado,
  ): Promise<string[]> {
    const previo = this.db.orm
      .select({ id: emisores.id, nombre: emisores.certificado_nombre })
      .from(emisores)
      .where(filtro)
      .for('update')
      .as('previo');

    const rows = await this.db.orm
      .update(emisores)
      .set({
        ...certificado,
        certificado_valido_hasta: fechaDeCertificado(
          certificado.certificado_valido_hasta,
        ),
        certificado_updated_at: sql`now()`,
      })
      .from(previo)
      .where(eq(emisores.id, previo.id))
      .returning({ nombre: previo.nombre, ruc: emisores.ruc });
    await this.olvidarEnCache(rows);
    return rows.flatMap((row) => row.nombre ?? []);
  }

  private olvidarEnCache(rows: { ruc: string }[]): Promise<void> {
    return this.emisionCache.olvidarEmisores(rows.map((row) => row.ruc));
  }

  async findCertificadoActivoByRuc(
    ruc: string,
  ): Promise<
    | Pick<
        EmisoresSelect,
        | 'certificado_nombre'
        | 'certificado_password_encrypted'
        | 'certificado_updated_at'
      >
    | undefined
  > {
    const rows = await this.db.orm
      .select({
        certificado_nombre: emisores.certificado_nombre,
        certificado_password_encrypted: emisores.certificado_password_encrypted,
        certificado_updated_at: emisores.certificado_updated_at,
      })
      .from(emisores)
      .where(and(eq(emisores.ruc, ruc), eq(emisores.estado, 'ACTIVO')));
    return rows[0];
  }
}
