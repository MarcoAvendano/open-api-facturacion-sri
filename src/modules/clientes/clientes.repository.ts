import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, ilike, or, sql } from 'drizzle-orm';
import { contains } from '../../common/utils/like.utils';
import { pgRowCount } from '../../database/column-types';
import { DatabaseService } from '../../database/database.service';
import {
  clientes,
  type ClientesInsert,
  type ClientesSelect,
  type ClientesUpdate,
} from '../../database/schema';
import {
  bloquearCatalogo,
  vincularAnterioresCliente,
} from '../vinculos/vinculos.repository';
import type { QueryCatalogoDto } from './dto/catalogo.dto';

/** Todas las consultas filtran por tenant. */
@Injectable()
export class ClientesRepository {
  constructor(private readonly db: DatabaseService) {}

  async findPage(
    tenantId: string,
    { q, estado = 'ACTIVO', origen, page = 1, limit = 20 }: QueryCatalogoDto,
  ): Promise<{ data: ClientesSelect[]; total: number }> {
    const where = and(
      eq(clientes.tenant_id, tenantId),
      eq(clientes.estado, estado),
      origen ? eq(clientes.origen, origen) : undefined,
      q
        ? or(
            ilike(clientes.razon_social, contains(q)),
            ilike(clientes.identificacion, contains(q)),
          )
        : undefined,
    );
    const [{ total }] = await this.db.orm
      .select({ total: count() })
      .from(clientes)
      .where(where);
    const data = await this.db.orm
      .select()
      .from(clientes)
      .where(where)
      .orderBy(asc(clientes.razon_social), asc(clientes.id))
      .limit(pgRowCount(limit))
      .offset(pgRowCount((page - 1) * limit));
    return { data, total };
  }

  async findById(
    tenantId: string,
    id: string,
  ): Promise<ClientesSelect | undefined> {
    const [row] = await this.db.orm
      .select()
      .from(clientes)
      .where(and(eq(clientes.tenant_id, tenantId), eq(clientes.id, id)));
    return row;
  }

  async findByIdentificacion(
    tenantId: string,
    tipoIdentificacion: string,
    identificacion: string,
  ): Promise<ClientesSelect | undefined> {
    const [row] = await this.db.orm
      .select()
      .from(clientes)
      .where(
        and(
          eq(clientes.tenant_id, tenantId),
          eq(clientes.tipo_identificacion, tipoIdentificacion),
          eq(clientes.identificacion, identificacion),
        ),
      );
    return row;
  }

  /** En la misma transacción vincula los comprobantes anteriores. */
  async create(data: ClientesInsert): Promise<ClientesSelect> {
    return this.db.transaction(async (tx) => {
      await bloquearCatalogo(tx, data.tenant_id);
      const [row] = await tx.insert(clientes).values(data).returning();
      await vincularAnterioresCliente(tx, row);
      return row;
    });
  }

  async update(
    tenantId: string,
    id: string,
    changes: ClientesUpdate,
  ): Promise<ClientesSelect | undefined> {
    const [row] = await this.db.orm
      .update(clientes)
      .set({ ...changes, updated_at: sql`now()` })
      .where(and(eq(clientes.tenant_id, tenantId), eq(clientes.id, id)))
      .returning();
    return row;
  }
}
