import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { EmisionCacheService } from '../../common/cache/emision-cache.service';
import { pgInput } from '../../database/column-types';
import { DatabaseService } from '../../database/database.service';
import { Ambiente } from '../sri/constants';
import {
  emisores,
  establecimientos,
  puntos_emision,
  secuenciales,
  type EstablecimientosSelect,
  type PuntosEmisionSelect,
  type PuntosEmisionUpdate,
  type SecuencialesSelect,
} from '../../database/schema';

export type PuntoConEstablecimiento = Omit<PuntosEmisionSelect, 'codigo'> &
  Pick<EstablecimientosSelect, 'emisor_id' | 'direccion'> & {
    establecimiento: string;
    punto_emision: string;
  };

export type SecuencialConPunto = SecuencialesSelect &
  Pick<PuntoConEstablecimiento, 'establecimiento' | 'punto_emision'>;

@Injectable()
export class PuntosEmisionRepository {
  constructor(
    private readonly db: DatabaseService,
    private readonly emisionCache: EmisionCacheService,
  ) {}

  private selectConEstablecimiento() {
    return this.db.orm
      .select({
        id: puntos_emision.id,
        emisor_id: establecimientos.emisor_id,
        establecimiento_id: puntos_emision.establecimiento_id,
        establecimiento: establecimientos.codigo,
        punto_emision: puntos_emision.codigo,
        direccion: establecimientos.direccion,
        descripcion: puntos_emision.descripcion,
        estado: puntos_emision.estado,
        created_at: puntos_emision.created_at,
      })
      .from(puntos_emision)
      .innerJoin(
        establecimientos,
        eq(puntos_emision.establecimiento_id, establecimientos.id),
      );
  }

  async findManyByEmisor(emisorId: string): Promise<PuntoConEstablecimiento[]> {
    return this.selectConEstablecimiento()
      .where(eq(establecimientos.emisor_id, emisorId))
      .orderBy(asc(establecimientos.codigo), asc(puntos_emision.codigo));
  }

  /** Los puntos en los que se puede emitir: activos, de un establecimiento activo. */
  async findActivosByEmisor(
    emisorId: string,
  ): Promise<PuntoConEstablecimiento[]> {
    return this.selectConEstablecimiento().where(
      and(
        eq(establecimientos.emisor_id, emisorId),
        eq(establecimientos.estado, 'ACTIVO'),
        eq(puntos_emision.estado, 'ACTIVO'),
      ),
    );
  }

  /** Exige el emisor: un punto ajeno no se encuentra. */
  async findOne(
    emisorId: string,
    id: string,
  ): Promise<PuntoConEstablecimiento | undefined> {
    const rows = await this.selectConEstablecimiento().where(
      and(eq(establecimientos.emisor_id, emisorId), eq(puntos_emision.id, id)),
    );
    return rows[0];
  }

  async emisorExists(emisorId: string): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: emisores.id })
      .from(emisores)
      .where(eq(emisores.id, emisorId));
    return rows.length > 0;
  }

  async establecimientoExists(
    emisorId: string,
    codigo: string,
  ): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: establecimientos.id })
      .from(establecimientos)
      .where(
        and(
          eq(establecimientos.emisor_id, emisorId),
          eq(establecimientos.codigo, codigo),
        ),
      );
    return rows.length > 0;
  }

  async existsByCodigo(
    emisorId: string,
    establecimiento: string,
    puntoEmision: string,
  ): Promise<boolean> {
    const rows = await this.selectConEstablecimiento().where(
      and(
        eq(establecimientos.emisor_id, emisorId),
        eq(establecimientos.codigo, establecimiento),
        eq(puntos_emision.codigo, puntoEmision),
      ),
    );
    return rows.length > 0;
  }

  /**
   * Crea el punto con sus secuenciales en 0 para cada ambiente, y el
   * establecimiento si no existe,
   * todo o nada. Si ya existe, `direccion` reemplaza la suya cuando se indica.
   */
  async createConSecuenciales(data: {
    emisorId: string;
    establecimiento: string;
    direccion: string | null;
    puntoEmision: string;
    descripcion: string | null;
    tiposComprobante: string[];
  }): Promise<{ id: string; establecimientoCreado: boolean }> {
    return this.db.transaction(async (tx) => {
      const [existente] = await tx
        .select({ id: establecimientos.id })
        .from(establecimientos)
        .where(
          and(
            eq(establecimientos.emisor_id, data.emisorId),
            eq(establecimientos.codigo, data.establecimiento),
          ),
        );
      let establecimientoId = existente?.id;

      if (!establecimientoId) {
        const [creado] = await tx
          .insert(establecimientos)
          .values({
            emisor_id: data.emisorId,
            codigo: data.establecimiento,
            // La columna es obligatoria: sin dirección, PostgreSQL lo rechaza
            direccion: pgInput(data.direccion),
            estado: 'ACTIVO',
          })
          .returning({ id: establecimientos.id });
        establecimientoId = creado.id;
      } else if (data.direccion) {
        await tx
          .update(establecimientos)
          .set({ direccion: data.direccion })
          .where(eq(establecimientos.id, establecimientoId));
      }

      const [punto] = await tx
        .insert(puntos_emision)
        .values({
          establecimiento_id: establecimientoId,
          codigo: data.puntoEmision,
          descripcion: data.descripcion,
          estado: 'ACTIVO',
        })
        .returning({ id: puntos_emision.id });

      await tx.insert(secuenciales).values(
        data.tiposComprobante.flatMap((tipo_comprobante) =>
          Object.values(Ambiente).map((ambiente) => ({
            punto_emision_id: punto.id,
            tipo_comprobante,
            ambiente,
            ultimo_secuencial: 0,
          })),
        ),
      );

      return { id: punto.id, establecimientoCreado: !existente };
    });
  }

  async updateDireccion(puntoId: string, direccion: string): Promise<void> {
    await this.db.orm
      .update(establecimientos)
      .set({ direccion })
      .from(puntos_emision)
      .where(
        and(
          eq(puntos_emision.id, puntoId),
          eq(establecimientos.id, puntos_emision.establecimiento_id),
        ),
      );
  }

  async update(id: string, changes: PuntosEmisionUpdate): Promise<void> {
    await this.db.orm
      .update(puntos_emision)
      .set(changes)
      .where(eq(puntos_emision.id, id));
    const [punto] = await this.selectConEstablecimiento().where(
      eq(puntos_emision.id, id),
    );
    if (punto) {
      await this.emisionCache.olvidarPuntoEmision(
        punto.emisor_id,
        punto.establecimiento,
        punto.punto_emision,
      );
    }
  }

  async findSecuencialesByEmisor(
    emisorId: string,
    ambiente: Ambiente,
  ): Promise<SecuencialConPunto[]> {
    return this.db.orm
      .select({
        id: secuenciales.id,
        punto_emision_id: secuenciales.punto_emision_id,
        tipo_comprobante: secuenciales.tipo_comprobante,
        ultimo_secuencial: secuenciales.ultimo_secuencial,
        updated_at: secuenciales.updated_at,
        ambiente: secuenciales.ambiente,
        establecimiento: establecimientos.codigo,
        punto_emision: puntos_emision.codigo,
      })
      .from(secuenciales)
      .innerJoin(
        puntos_emision,
        eq(secuenciales.punto_emision_id, puntos_emision.id),
      )
      .innerJoin(
        establecimientos,
        eq(puntos_emision.establecimiento_id, establecimientos.id),
      )
      .where(
        and(
          eq(establecimientos.emisor_id, emisorId),
          eq(secuenciales.ambiente, ambiente),
        ),
      )
      .orderBy(
        asc(establecimientos.codigo),
        asc(puntos_emision.codigo),
        asc(secuenciales.tipo_comprobante),
      );
  }

  async findSecuenciales(
    puntoId: string,
    ambiente: Ambiente,
  ): Promise<SecuencialesSelect[]> {
    return this.db.orm
      .select()
      .from(secuenciales)
      .where(
        and(
          eq(secuenciales.punto_emision_id, puntoId),
          eq(secuenciales.ambiente, ambiente),
        ),
      )
      .orderBy(asc(secuenciales.tipo_comprobante));
  }

  async updateSecuencial(
    puntoId: string,
    tipoComprobante: string,
    ultimoSecuencial: number,
    ambiente: Ambiente,
  ): Promise<SecuencialesSelect | undefined> {
    const rows = await this.db.orm
      .update(secuenciales)
      .set({
        // El DTO no valida el tipo: PostgreSQL rechaza lo que no sea entero
        ultimo_secuencial: pgInput(ultimoSecuencial),
        updated_at: sql`now()`,
      })
      .where(
        and(
          eq(secuenciales.punto_emision_id, puntoId),
          eq(secuenciales.tipo_comprobante, tipoComprobante),
          eq(secuenciales.ambiente, ambiente),
        ),
      )
      .returning();
    return rows[0];
  }
}
