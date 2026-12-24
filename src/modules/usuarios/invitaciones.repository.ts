import { Injectable } from '@nestjs/common';
import { and, desc, eq, exists, gt, isNull, or, sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import {
  invitaciones,
  tenants,
  usuarios,
  type InvitacionesInsert,
} from '../../database/schema';

const pendiente = and(
  isNull(invitaciones.aceptada_at),
  isNull(invitaciones.anulada_at),
);

/** Fila sin `token_hash`: el hash nunca sale del repository. */
const columnasPublicas = {
  id: invitaciones.id,
  email: invitaciones.email,
  rol: invitaciones.rol,
  tenant_id: invitaciones.tenant_id,
  tenant_nombre: tenants.nombre,
  expira_at: invitaciones.expira_at,
  created_at: invitaciones.created_at,
};
const columnasDelEnlace = {
  id: invitaciones.id,
  email: invitaciones.email,
  expira_at: invitaciones.expira_at,
};

/** Acceso a datos de las invitaciones. Sin reglas de negocio ni errores HTTP. */
@Injectable()
export class InvitacionesRepository {
  constructor(private readonly db: DatabaseService) {}

  async create(data: InvitacionesInsert) {
    const [row] = await this.db.orm
      .insert(invitaciones)
      .values(data)
      .returning(columnasDelEnlace);
    return row;
  }

  /** Sin aceptar ni anular; incluye las vencidas, que se pueden regenerar. */
  async findPending() {
    return this.db.orm
      .select(columnasPublicas)
      .from(invitaciones)
      .leftJoin(tenants, eq(tenants.id, invitaciones.tenant_id))
      .where(pendiente)
      .orderBy(desc(invitaciones.created_at), desc(invitaciones.id));
  }

  /** Cambia el token: el enlace anterior deja de servir. */
  async renew(id: string, tokenHash: string, expiraAt: Date) {
    const rows = await this.db.orm
      .update(invitaciones)
      .set({ token_hash: tokenHash, expira_at: expiraAt })
      .where(and(eq(invitaciones.id, id), pendiente))
      .returning(columnasDelEnlace);
    return rows.at(0);
  }

  async cancel(id: string): Promise<boolean> {
    const rows = await this.db.orm
      .update(invitaciones)
      .set({ anulada_at: sql`now()` })
      .where(and(eq(invitaciones.id, id), pendiente))
      .returning({ id: invitaciones.id });
    return rows.length > 0;
  }

  private vigente(tokenHash: string) {
    return and(
      eq(invitaciones.token_hash, tokenHash),
      pendiente,
      gt(invitaciones.expira_at, sql`now()`),
    );
  }

  /** Solo si se puede aceptar: pendiente, sin vencer y con el tenant activo. */
  async findUsable(tokenHash: string) {
    const rows = await this.db.orm
      .select(columnasPublicas)
      .from(invitaciones)
      .leftJoin(tenants, eq(tenants.id, invitaciones.tenant_id))
      .where(
        and(
          this.vigente(tokenHash),
          or(isNull(invitaciones.tenant_id), eq(tenants.estado, 'ACTIVO')),
        ),
      )
      .limit(1);
    return rows.at(0);
  }

  /**
   * Consume la invitación y crea el usuario, o ninguna de las dos cosas. El
   * UPDATE condicionado hace que solo una de dos peticiones simultáneas gane.
   */
  async accept(tokenHash: string, passwordHash: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [invitacion] = await tx
        .update(invitaciones)
        .set({ aceptada_at: sql`now()` })
        .where(
          and(
            this.vigente(tokenHash),
            or(
              isNull(invitaciones.tenant_id),
              // Pudo suspenderse mientras se calculaba el hash
              exists(
                tx
                  .select({ id: tenants.id })
                  .from(tenants)
                  .where(
                    and(
                      eq(tenants.id, invitaciones.tenant_id),
                      eq(tenants.estado, 'ACTIVO'),
                    ),
                  ),
              ),
            ),
          ),
        )
        .returning({
          email: invitaciones.email,
          rol: invitaciones.rol,
          tenant_id: invitaciones.tenant_id,
        });
      if (!invitacion) return false;
      await tx
        .insert(usuarios)
        .values({ ...invitacion, password_hash: passwordHash, activo: true });
      return true;
    });
  }
}
