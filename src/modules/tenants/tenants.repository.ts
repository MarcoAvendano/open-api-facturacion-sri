import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  gt,
  ilike,
  sql,
} from 'drizzle-orm';
import { pgRowCount } from '../../database/column-types';
import { DatabaseService } from '../../database/database.service';
import {
  emisores,
  tenants,
  type TenantsInsert,
  type TenantsSelect,
  type TenantsUpdate,
} from '../../database/schema';

/** `%`, `_` y `\` son comodines de LIKE: se escapan para buscarlos como texto. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

export type TenantConEmisores = TenantsSelect & { emisores_count: number };

@Injectable()
export class TenantsRepository {
  constructor(private readonly db: DatabaseService) {}

  private selectConEmisores() {
    const { orm } = this.db;
    const emisoresDelTenant = orm
      .select({ total: count() })
      .from(emisores)
      .where(eq(emisores.tenant_id, tenants.id));

    return orm
      .select({
        ...getTableColumns(tenants),
        emisores_count: sql<number>`(${emisoresDelTenant})`.mapWith(Number),
      })
      .from(tenants);
  }

  /**
   * Página ordenada por id; `cursor` es el último id de la página anterior.
   * `q` busca por parte del nombre, sin distinguir mayúsculas.
   */
  async findMany(filters: {
    limit: number;
    q?: string;
    cursor?: string;
    plan?: string;
    estado?: string;
  }): Promise<TenantConEmisores[]> {
    return this.selectConEmisores()
      .where(
        and(
          filters.cursor ? gt(tenants.id, filters.cursor) : undefined,
          filters.q
            ? ilike(tenants.nombre, `%${escapeLike(filters.q)}%`)
            : undefined,
          filters.plan ? eq(tenants.plan, filters.plan) : undefined,
          filters.estado ? eq(tenants.estado, filters.estado) : undefined,
        ),
      )
      .orderBy(asc(tenants.id))
      .limit(pgRowCount(filters.limit));
  }

  async findById(id: string): Promise<TenantConEmisores | undefined> {
    const rows = await this.selectConEmisores().where(eq(tenants.id, id));
    return rows[0];
  }

  async create(data: TenantsInsert): Promise<TenantsSelect> {
    const [tenant] = await this.db.orm.insert(tenants).values(data).returning();
    return tenant;
  }

  async update(id: string, changes: TenantsUpdate): Promise<void> {
    await this.db.orm
      .update(tenants)
      .set({ ...changes, updated_at: sql`now()` })
      .where(eq(tenants.id, id));
  }
}
