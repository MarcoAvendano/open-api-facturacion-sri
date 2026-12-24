import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, ilike, sql } from 'drizzle-orm';
import { contains } from '../../common/utils/like.utils';
import { pgRowCount } from '../../database/column-types';
import { DatabaseService, type OrmTx } from '../../database/database.service';
import { sameEmail } from '../../database/same-email';
import { tenants, usuarios, type UsuariosUpdate } from '../../database/schema';
import { UserRole } from '../auth/dto/auth.dto';

/** Fila sin `password_hash`: el hash nunca sale del repository. */
const columnasPublicas = {
  id: usuarios.id,
  email: usuarios.email,
  rol: usuarios.rol,
  tenant_id: usuarios.tenant_id,
  tenant_nombre: tenants.nombre,
  activo: usuarios.activo,
  last_login: usuarios.last_login,
  created_at: usuarios.created_at,
};

/** Acceso a datos de los usuarios. Sin reglas de negocio ni errores HTTP. */
@Injectable()
export class UsuariosRepository {
  constructor(private readonly db: DatabaseService) {}

  private selectPublico(orm: OrmTx = this.db.orm) {
    return orm
      .select(columnasPublicas)
      .from(usuarios)
      .leftJoin(tenants, eq(tenants.id, usuarios.tenant_id));
  }

  /** Página ordenada por email; `cursor` es el id del último usuario visto. */
  async findMany(filters: {
    limit: number;
    cursor?: string;
    q?: string;
    rol?: UserRole;
    activo?: boolean;
    tenantId?: string;
  }) {
    const { cursor, q, rol, activo, tenantId } = filters;
    const emailDelCursor = sql`(SELECT u.email FROM usuarios u WHERE u.id = ${cursor})`;
    return this.selectPublico()
      .where(
        and(
          cursor ? gt(usuarios.email, emailDelCursor) : undefined,
          q ? ilike(usuarios.email, contains(q)) : undefined,
          rol ? eq(usuarios.rol, rol) : undefined,
          activo === undefined ? undefined : eq(usuarios.activo, activo),
          tenantId ? eq(usuarios.tenant_id, tenantId) : undefined,
        ),
      )
      .orderBy(asc(usuarios.email))
      .limit(pgRowCount(filters.limit));
  }

  async findById(id: string, tx?: OrmTx) {
    const rows = await this.selectPublico(tx).where(eq(usuarios.id, id));
    return rows.at(0);
  }

  async emailExists(email: string): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: usuarios.id })
      .from(usuarios)
      .where(sameEmail(email))
      .limit(1);
    return rows.length > 0;
  }

  async activeTenantExists(
    tenantId: string,
    orm: OrmTx = this.db.orm,
  ): Promise<boolean> {
    const rows = await orm
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.estado, 'ACTIVO')))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Bloquea a los superadmins activos hasta el fin de la transacción y devuelve
   * sus ids. El orden fijo evita interbloqueos entre dos llamadas.
   */
  async lockActiveSuperadmins(tx: OrmTx): Promise<string[]> {
    const rows = await tx
      .select({ id: usuarios.id })
      .from(usuarios)
      .where(
        and(eq(usuarios.rol, UserRole.SUPERADMIN), eq(usuarios.activo, true)),
      )
      .orderBy(asc(usuarios.id))
      .for('update');
    return rows.map((row) => row.id);
  }

  async update(id: string, changes: UsuariosUpdate, tx: OrmTx): Promise<void> {
    await tx
      .update(usuarios)
      .set({ ...changes, updated_at: sql`now()` })
      .where(eq(usuarios.id, id));
  }
}

export type UsuarioPublico = NonNullable<
  Awaited<ReturnType<UsuariosRepository['findById']>>
>;
