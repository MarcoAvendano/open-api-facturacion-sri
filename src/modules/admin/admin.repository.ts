import { Injectable } from '@nestjs/common';
import { and, count, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import {
  api_keys,
  invitaciones,
  tenants,
  usuarios,
} from '../../database/schema';
import type { ResumenResponseDto } from './dto';

const countIf = (condition: SQL) =>
  sql<number>`count(*) FILTER (WHERE ${condition})`.mapWith(Number);

/** Conteos para el inicio del panel de administración. */
@Injectable()
export class AdminRepository {
  constructor(private readonly db: DatabaseService) {}

  async count(): Promise<ResumenResponseDto> {
    const { orm } = this.db;
    const [[tenantsCount], [usuariosCount], [invitacionesCount], [keysCount]] =
      await Promise.all([
        orm
          .select({
            total: count(),
            activos: countIf(eq(tenants.estado, 'ACTIVO')),
            suspendidos: countIf(eq(tenants.estado, 'SUSPENDIDO')),
            inactivos: countIf(eq(tenants.estado, 'INACTIVO')),
          })
          .from(tenants),
        orm
          .select({
            total: count(),
            activos: countIf(eq(usuarios.activo, true)),
          })
          .from(usuarios),
        orm
          .select({
            pendientes: countIf(sql`${invitaciones.expira_at} > now()`),
            vencidas: countIf(sql`${invitaciones.expira_at} <= now()`),
          })
          .from(invitaciones)
          .where(
            and(
              isNull(invitaciones.aceptada_at),
              isNull(invitaciones.anulada_at),
            ),
          ),
        orm
          .select({ vigentes: count() })
          .from(api_keys)
          .where(
            and(
              isNull(api_keys.revocada_at),
              sql`(${api_keys.expira_at} IS NULL OR ${api_keys.expira_at} > now())`,
            ),
          ),
      ]);
    return {
      tenants: tenantsCount,
      usuarios: usuariosCount,
      invitaciones: invitacionesCount,
      apiKeys: keysCount,
    };
  }
}
