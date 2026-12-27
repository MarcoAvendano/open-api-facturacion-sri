import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, ilike, or, sql } from 'drizzle-orm';
import { contains } from '../../common/utils/like.utils';
import { pgRowCount } from '../../database/column-types';
import { DatabaseService } from '../../database/database.service';
import {
  productos,
  type ProductosInsert,
  type ProductosSelect,
  type ProductosUpdate,
} from '../../database/schema';
import {
  bloquearCatalogo,
  vincularAnterioresProducto,
} from '../vinculos/vinculos.repository';
import type { QueryCatalogoDto } from '../clientes/dto/catalogo.dto';

/** Todas las consultas filtran por tenant. */
@Injectable()
export class ProductosRepository {
  constructor(private readonly db: DatabaseService) {}

  async findPage(
    tenantId: string,
    { q, estado = 'ACTIVO', origen, page = 1, limit = 20 }: QueryCatalogoDto,
  ): Promise<{ data: ProductosSelect[]; total: number }> {
    const where = and(
      eq(productos.tenant_id, tenantId),
      eq(productos.estado, estado),
      origen ? eq(productos.origen, origen) : undefined,
      q
        ? or(
            ilike(productos.nombre, contains(q)),
            ilike(productos.codigo, contains(q)),
            ilike(productos.codigo_auxiliar, contains(q)),
          )
        : undefined,
    );
    const [{ total }] = await this.db.orm
      .select({ total: count() })
      .from(productos)
      .where(where);
    const data = await this.db.orm
      .select()
      .from(productos)
      .where(where)
      .orderBy(asc(productos.nombre), asc(productos.id))
      .limit(pgRowCount(limit))
      .offset(pgRowCount((page - 1) * limit));
    return { data, total };
  }

  async findById(
    tenantId: string,
    id: string,
  ): Promise<ProductosSelect | undefined> {
    const [row] = await this.db.orm
      .select()
      .from(productos)
      .where(and(eq(productos.tenant_id, tenantId), eq(productos.id, id)));
    return row;
  }

  async findByCodigo(
    tenantId: string,
    codigo: string,
  ): Promise<ProductosSelect | undefined> {
    const [row] = await this.db.orm
      .select()
      .from(productos)
      .where(
        and(eq(productos.tenant_id, tenantId), eq(productos.codigo, codigo)),
      );
    return row;
  }

  /** En la misma transacción vincula los comprobantes anteriores. */
  async create(data: ProductosInsert): Promise<ProductosSelect> {
    return this.db.transaction(async (tx) => {
      await bloquearCatalogo(tx, data.tenant_id);
      const [row] = await tx.insert(productos).values(data).returning();
      await vincularAnterioresProducto(tx, row);
      return row;
    });
  }

  async update(
    tenantId: string,
    id: string,
    changes: ProductosUpdate,
  ): Promise<ProductosSelect | undefined> {
    const [row] = await this.db.orm
      .update(productos)
      .set({ ...changes, updated_at: sql`now()` })
      .where(and(eq(productos.tenant_id, tenantId), eq(productos.id, id)))
      .returning();
    return row;
  }
}
