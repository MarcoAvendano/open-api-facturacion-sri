import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { pgRowCount } from '../../database/column-types';
import { DatabaseService } from '../../database/database.service';
import {
  emisores,
  type EmisoresInsert,
  type EmisoresSelect,
  type EmisoresUpdate,
} from '../../database/schema';

/** Lo que se puede mostrar de un emisor: sin el P12 ni las contraseñas. */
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
  created_at: emisores.created_at,
  updated_at: emisores.updated_at,
};

export type EmisorPublico = Pick<
  EmisoresSelect,
  Exclude<keyof typeof columnasPublicas, 'tiene_certificado'>
> & { tiene_certificado: boolean };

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
const fechaDeCertificado = (fecha: Date | null) => sql<Date>`${fecha}`;

type PageFilters = { limit: number; estado: string; cursor?: string };

@Injectable()
export class EmisoresRepository {
  constructor(private readonly db: DatabaseService) {}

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

  async findIdByRuc(
    ruc: string,
  ): Promise<Pick<EmisoresSelect, 'id'> | undefined> {
    const rows = await this.db.orm
      .select({ id: emisores.id })
      .from(emisores)
      .where(eq(emisores.ruc, ruc));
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
    await this.db.orm
      .update(emisores)
      .set({ ...changes, updated_at: sql`now()` })
      .where(eq(emisores.id, id));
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
    await this.db.orm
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
      .where(eq(emisores.id, id));
  }

  /** No borra `certificado_nombre`. */
  async clearCertificado(id: string): Promise<void> {
    await this.update(id, sinCertificado);
  }

  async clearCertificadoByNombre(
    nombre: string,
  ): Promise<Pick<EmisoresSelect, 'id' | 'ruc'>[]> {
    return this.db.orm
      .update(emisores)
      .set({
        ...sinCertificado,
        certificado_nombre: null,
        updated_at: sql`now()`,
      })
      .where(eq(emisores.certificado_nombre, nombre))
      .returning({ id: emisores.id, ruc: emisores.ruc });
  }

  async findResumenByCertificado(
    nombre: string,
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
      .where(eq(emisores.certificado_nombre, nombre))
      .limit(1);
    return rows[0];
  }

  async findTenantByCertificado(
    nombre: string,
  ): Promise<Pick<EmisoresSelect, 'tenant_id'> | undefined> {
    const rows = await this.db.orm
      .select({ tenant_id: emisores.tenant_id })
      .from(emisores)
      .where(eq(emisores.certificado_nombre, nombre))
      .limit(1);
    return rows[0];
  }

  /** Vincula por RUC el certificado guardado en disco y en la base. */
  async linkCertificadoByRuc(
    ruc: string,
    certificado: Pick<
      EmisoresSelect,
      | 'certificado_nombre'
      | 'certificado_password_encrypted'
      | 'certificado_valido_hasta'
      | 'certificado_sujeto'
      | 'certificado_p12'
    >,
  ): Promise<void> {
    await this.db.orm
      .update(emisores)
      .set({
        ...certificado,
        certificado_valido_hasta: fechaDeCertificado(
          certificado.certificado_valido_hasta,
        ),
        certificado_updated_at: sql`now()`,
      })
      .where(eq(emisores.ruc, ruc));
  }

  async findCertificadoActivoByRuc(
    ruc: string,
  ): Promise<
    | Pick<
        EmisoresSelect,
        'certificado_nombre' | 'certificado_password_encrypted'
      >
    | undefined
  > {
    const rows = await this.db.orm
      .select({
        certificado_nombre: emisores.certificado_nombre,
        certificado_password_encrypted: emisores.certificado_password_encrypted,
      })
      .from(emisores)
      .where(and(eq(emisores.ruc, ruc), eq(emisores.estado, 'ACTIVO')));
    return rows[0];
  }
}
