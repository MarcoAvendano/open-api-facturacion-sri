import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { pgInput } from '../../database/column-types';
import { DatabaseService } from '../../database/database.service';
import {
  catalogo_retenciones,
  type CatalogoRetencionesInsert,
  type CatalogoRetencionesSelect,
} from '../../database/schema';

/** Valores tal como llegan de la API: PostgreSQL convierte número y fechas. */
type RetencionInput = Required<
  Pick<CatalogoRetencionesInsert, 'tipo' | 'codigo' | 'descripcion' | 'activo'>
> & {
  porcentaje: number;
  vigente_desde: string;
  vigente_hasta: string | null;
};

@Injectable()
export class CatalogosRepository {
  constructor(private readonly db: DatabaseService) {}

  async findAll(
    includeInactive: boolean,
  ): Promise<CatalogoRetencionesSelect[]> {
    return this.db.orm
      .select()
      .from(catalogo_retenciones)
      .where(
        includeInactive ? undefined : eq(catalogo_retenciones.activo, true),
      )
      .orderBy(
        asc(catalogo_retenciones.tipo),
        asc(catalogo_retenciones.codigo),
      );
  }

  async findById(id: string): Promise<CatalogoRetencionesSelect | undefined> {
    const rows = await this.db.orm
      .select()
      .from(catalogo_retenciones)
      .where(eq(catalogo_retenciones.id, id));
    return rows[0];
  }

  async existsByCodigo(tipo: string, codigo: string): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: catalogo_retenciones.id })
      .from(catalogo_retenciones)
      .where(
        and(
          eq(catalogo_retenciones.tipo, tipo),
          eq(catalogo_retenciones.codigo, codigo),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async create(data: RetencionInput): Promise<CatalogoRetencionesSelect> {
    const [retencion] = await this.db.orm
      .insert(catalogo_retenciones)
      .values({
        ...data,
        porcentaje: pgInput(data.porcentaje),
        vigente_desde: pgInput(data.vigente_desde),
        vigente_hasta: pgInput(data.vigente_hasta),
      })
      .returning();
    return retencion;
  }

  async update(
    id: string,
    changes: Partial<RetencionInput>,
  ): Promise<CatalogoRetencionesSelect> {
    const { porcentaje, vigente_desde, vigente_hasta, ...rest } = changes;
    const [retencion] = await this.db.orm
      .update(catalogo_retenciones)
      .set({
        ...rest,
        ...(porcentaje !== undefined && { porcentaje: pgInput(porcentaje) }),
        ...(vigente_desde !== undefined && {
          vigente_desde: pgInput(vigente_desde),
        }),
        ...(vigente_hasta !== undefined && {
          vigente_hasta: pgInput(vigente_hasta),
        }),
        updated_at: sql`now()`,
      })
      .where(eq(catalogo_retenciones.id, id))
      .returning();
    return retencion;
  }
}
