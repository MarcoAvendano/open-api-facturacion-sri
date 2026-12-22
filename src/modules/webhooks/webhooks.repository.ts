import { Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { pgInput } from '../../database/column-types';
import {
  webhook_configs,
  webhook_logs,
  type WebhookConfigsInsert,
  type WebhookConfigsSelect,
  type WebhookConfigsUpdate,
  type WebhookLogsInsert,
  type WebhookLogsSelect,
} from '../../database/schema';

export type WebhookSuscrito = Pick<
  WebhookConfigsSelect,
  'id' | 'url' | 'secreto' | 'reintentos_max'
>;

export type WebhookLog = Omit<WebhookLogsSelect, 'config_id'>;

@Injectable()
export class WebhooksRepository {
  constructor(private readonly db: DatabaseService) {}

  async findMany(emisorId?: string): Promise<WebhookConfigsSelect[]> {
    return this.db.orm
      .select()
      .from(webhook_configs)
      .where(emisorId ? eq(webhook_configs.emisor_id, emisorId) : undefined)
      .orderBy(desc(webhook_configs.created_at));
  }

  /** La condición de tenant es obligatoria: evita fugas entre tenants. */
  async findManyByTenant(
    tenantId: string,
    emisorId?: string,
  ): Promise<WebhookConfigsSelect[]> {
    return this.db.orm
      .select()
      .from(webhook_configs)
      .where(
        and(
          eq(webhook_configs.tenant_id, tenantId),
          emisorId ? eq(webhook_configs.emisor_id, emisorId) : undefined,
        ),
      )
      .orderBy(desc(webhook_configs.created_at));
  }

  async findById(id: string): Promise<WebhookConfigsSelect | undefined> {
    const rows = await this.db.orm
      .select()
      .from(webhook_configs)
      .where(eq(webhook_configs.id, id));
    return rows[0];
  }

  async findOwner(
    id: string,
  ): Promise<Pick<WebhookConfigsSelect, 'tenant_id'> | undefined> {
    const rows = await this.db.orm
      .select({ tenant_id: webhook_configs.tenant_id })
      .from(webhook_configs)
      .where(eq(webhook_configs.id, id));
    return rows[0];
  }

  /** Activos suscritos al evento; con emisor, también los que no tienen uno. */
  async findSubscribed(
    evento: string,
    emisorId?: string,
  ): Promise<WebhookSuscrito[]> {
    return this.db.orm
      .select({
        id: webhook_configs.id,
        url: webhook_configs.url,
        secreto: webhook_configs.secreto,
        reintentos_max: webhook_configs.reintentos_max,
      })
      .from(webhook_configs)
      .where(
        and(
          eq(webhook_configs.activo, true),
          sql`${evento} = any(${webhook_configs.eventos})`,
          emisorId
            ? or(
                isNull(webhook_configs.emisor_id),
                eq(webhook_configs.emisor_id, emisorId),
              )
            : undefined,
        ),
      );
  }

  async create(data: WebhookConfigsInsert): Promise<WebhookConfigsSelect> {
    const [webhook] = await this.db.orm
      .insert(webhook_configs)
      .values(data)
      .returning();
    return webhook;
  }

  async update(
    id: string,
    changes: WebhookConfigsUpdate,
  ): Promise<WebhookConfigsSelect | undefined> {
    const [webhook] = await this.db.orm
      .update(webhook_configs)
      .set({ ...changes, updated_at: sql`now()` })
      .where(eq(webhook_configs.id, id))
      .returning();
    return webhook;
  }

  async countLogs(configId: string): Promise<number> {
    const [row] = await this.db.orm
      .select({ total: count() })
      .from(webhook_logs)
      .where(eq(webhook_logs.config_id, configId));
    return row.total;
  }

  async findLogs(
    configId: string,
    limit: number,
    offset: number,
  ): Promise<WebhookLog[]> {
    const { config_id: _, ...columns } = getTableColumns(webhook_logs);
    return (
      this.db.orm
        .select({
          ...columns,
          // Sin el decoder de Drizzle, que volvería a parsear un JSON de texto.
          payload: sql<unknown>`${webhook_logs.payload}`,
        })
        .from(webhook_logs)
        .where(eq(webhook_logs.config_id, configId))
        .orderBy(desc(webhook_logs.created_at))
        // Drizzle omite un LIMIT negativo; así PostgreSQL lo sigue rechazando.
        .limit(pgInput<number>(limit) as unknown as number)
        .offset(pgInput<number>(offset) as unknown as number)
    );
  }

  async insertLog(data: WebhookLogsInsert): Promise<void> {
    await this.db.orm.insert(webhook_logs).values(data);
  }
}
