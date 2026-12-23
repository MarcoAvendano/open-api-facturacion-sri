import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import {
  api_keys,
  tenants,
  usuarios,
  type ApiKeysInsert,
  type ApiKeysSelect,
} from '../../database/schema';
import { UserRole } from '../auth/dto/auth.dto';

/** Fila sin `key_hash`: el hash nunca sale del repository. */
const columnasPublicas = {
  id: api_keys.id,
  nombre: api_keys.nombre,
  ambiente: api_keys.ambiente,
  key_hint: api_keys.key_hint,
  expira_at: api_keys.expira_at,
  ultimo_uso_at: api_keys.ultimo_uso_at,
  revocada_at: api_keys.revocada_at,
  created_at: api_keys.created_at,
};
export type ApiKeyPublica = Pick<ApiKeysSelect, keyof typeof columnasPublicas>;
export type ApiKeyVigente = Pick<
  ApiKeysSelect,
  'id' | 'tenant_id' | 'ambiente'
>;

/** Acceso a datos de las API keys. Sin reglas de negocio ni errores HTTP. */
@Injectable()
export class ApiKeysRepository {
  constructor(private readonly db: DatabaseService) {}

  /** Lee la base y no el JWT: el rol o el tenant pudieron cambiar después. */
  async isActiveAdmin(userId: string, tenantId: string): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: usuarios.id })
      .from(usuarios)
      .innerJoin(tenants, eq(tenants.id, usuarios.tenant_id))
      .where(
        and(
          eq(usuarios.id, userId),
          eq(usuarios.tenant_id, tenantId),
          eq(usuarios.rol, UserRole.ADMIN),
          eq(usuarios.activo, true),
          eq(tenants.estado, 'ACTIVO'),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async create(data: ApiKeysInsert): Promise<ApiKeyPublica> {
    const [row] = await this.db.orm
      .insert(api_keys)
      .values(data)
      .returning(columnasPublicas);
    return row;
  }

  async findByTenant(tenantId: string): Promise<ApiKeyPublica[]> {
    return this.db.orm
      .select(columnasPublicas)
      .from(api_keys)
      .where(eq(api_keys.tenant_id, tenantId))
      .orderBy(desc(api_keys.created_at), desc(api_keys.id));
  }

  /** Sin fila si no existe, es de otro tenant o ya estaba revocada. */
  async revoke(
    id: string,
    tenantId: string,
  ): Promise<ApiKeyPublica | undefined> {
    const rows = await this.db.orm
      .update(api_keys)
      .set({ revocada_at: sql`now()` })
      .where(
        and(
          eq(api_keys.id, id),
          eq(api_keys.tenant_id, tenantId),
          isNull(api_keys.revocada_at),
        ),
      )
      .returning(columnasPublicas);
    return rows[0];
  }

  /** Solo keys sin revocar ni vencer, de un tenant activo. */
  async findActiveByHash(keyHash: string): Promise<ApiKeyVigente | undefined> {
    const rows = await this.db.orm
      .select({
        id: api_keys.id,
        tenant_id: api_keys.tenant_id,
        ambiente: api_keys.ambiente,
      })
      .from(api_keys)
      .innerJoin(tenants, eq(tenants.id, api_keys.tenant_id))
      .where(
        and(
          eq(api_keys.key_hash, keyHash),
          isNull(api_keys.revocada_at),
          or(isNull(api_keys.expira_at), gt(api_keys.expira_at, sql`now()`)),
          eq(tenants.estado, 'ACTIVO'),
        ),
      )
      .limit(1);
    return rows[0];
  }

  /** Registra el último uso, como máximo una vez por minuto. */
  async touch(id: string): Promise<void> {
    await this.db.orm
      .update(api_keys)
      .set({ ultimo_uso_at: sql`now()` })
      .where(
        and(
          eq(api_keys.id, id),
          or(
            isNull(api_keys.ultimo_uso_at),
            lt(api_keys.ultimo_uso_at, sql`now() - interval '1 minute'`),
          ),
        ),
      );
  }
}
