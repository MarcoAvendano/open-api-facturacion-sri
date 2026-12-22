import { Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  lte,
  sql,
} from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { pgInput } from '../../database/column-types';
import {
  auditoria,
  type AuditoriaInsert,
  type AuditoriaSelect,
} from '../../database/schema';

export interface AuditFilters {
  usuarioId?: string;
  tenantId?: string;
  accion?: string;
  recurso?: string;
  recursoId?: string;
  fechaDesde?: string;
  fechaHasta?: string;
}

@Injectable()
export class AuditRepository {
  constructor(private readonly db: DatabaseService) {}

  private where(filters: AuditFilters) {
    return and(
      filters.usuarioId
        ? eq(auditoria.usuario_id, filters.usuarioId)
        : undefined,
      filters.tenantId ? eq(auditoria.tenant_id, filters.tenantId) : undefined,
      filters.accion ? eq(auditoria.accion, filters.accion) : undefined,
      filters.recurso ? eq(auditoria.recurso, filters.recurso) : undefined,
      filters.recursoId
        ? eq(auditoria.recurso_id, filters.recursoId)
        : undefined,
      filters.fechaDesde
        ? gte(auditoria.created_at, pgInput<Date>(filters.fechaDesde))
        : undefined,
      filters.fechaHasta
        ? lte(auditoria.created_at, pgInput<Date>(filters.fechaHasta))
        : undefined,
    );
  }

  async insert(entry: AuditoriaInsert): Promise<void> {
    await this.db.orm.insert(auditoria).values(entry);
  }

  async count(filters: AuditFilters): Promise<number> {
    const [row] = await this.db.orm
      .select({ total: count() })
      .from(auditoria)
      .where(this.where(filters));
    return row.total;
  }

  async findMany(
    filters: AuditFilters,
    limit: number,
    offset: number,
  ): Promise<AuditoriaSelect[]> {
    return (
      this.db.orm
        .select({
          ...getTableColumns(auditoria),
          // Sin el decoder de Drizzle, que volvería a parsear un JSON de texto.
          datos_anteriores: sql<unknown>`${auditoria.datos_anteriores}`,
          datos_nuevos: sql<unknown>`${auditoria.datos_nuevos}`,
          metadata: sql<unknown>`${auditoria.metadata}`,
        })
        .from(auditoria)
        .where(this.where(filters))
        .orderBy(desc(auditoria.created_at))
        // Drizzle omite un LIMIT negativo; así PostgreSQL lo sigue rechazando.
        .limit(pgInput<number>(limit) as unknown as number)
        .offset(pgInput<number>(offset) as unknown as number)
    );
  }
}
