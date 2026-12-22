import { Injectable } from '@nestjs/common';
import { and, eq, gte, isNull, or, sql, type Column } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import {
  catalogo_documentos_sustento,
  catalogo_formas_pago,
  catalogo_impuestos,
  catalogo_motivos_traslado,
  catalogo_retenciones,
  catalogo_tarifas_impuesto,
  catalogo_tipos_identificacion,
} from '../../database/schema';

const vigenteHoy = (vigenteHasta: Column) =>
  or(isNull(vigenteHasta), gte(vigenteHasta, sql`CURRENT_DATE`));

/** Códigos activos y vigentes contra los que se validan los comprobantes. */
@Injectable()
export class CatalogosVigentesRepository {
  constructor(private readonly db: DatabaseService) {}

  async findTarifas() {
    return this.db.orm
      .select({
        codigo_porcentaje: catalogo_tarifas_impuesto.codigo_porcentaje,
        descripcion: catalogo_tarifas_impuesto.descripcion,
        porcentaje: catalogo_tarifas_impuesto.porcentaje,
        impuesto_codigo: catalogo_impuestos.codigo,
        impuesto_nombre: catalogo_impuestos.nombre,
      })
      .from(catalogo_tarifas_impuesto)
      .innerJoin(
        catalogo_impuestos,
        eq(catalogo_tarifas_impuesto.impuesto_id, catalogo_impuestos.id),
      )
      .where(
        and(
          eq(catalogo_tarifas_impuesto.activo, true),
          vigenteHoy(catalogo_tarifas_impuesto.vigente_hasta),
        ),
      );
  }

  async findRetenciones() {
    return this.db.orm
      .select({
        tipo: catalogo_retenciones.tipo,
        codigo: catalogo_retenciones.codigo,
        descripcion: catalogo_retenciones.descripcion,
        porcentaje: catalogo_retenciones.porcentaje,
      })
      .from(catalogo_retenciones)
      .where(
        and(
          eq(catalogo_retenciones.activo, true),
          vigenteHoy(catalogo_retenciones.vigente_hasta),
        ),
      );
  }

  async findFormasPago() {
    return this.db.orm
      .select({
        codigo: catalogo_formas_pago.codigo,
        descripcion: catalogo_formas_pago.descripcion,
      })
      .from(catalogo_formas_pago)
      .where(eq(catalogo_formas_pago.activo, true));
  }

  async findTiposIdentificacion() {
    return this.db.orm
      .select({
        codigo: catalogo_tipos_identificacion.codigo,
        descripcion: catalogo_tipos_identificacion.descripcion,
        longitud: catalogo_tipos_identificacion.longitud,
        regex_validacion: catalogo_tipos_identificacion.regex_validacion,
      })
      .from(catalogo_tipos_identificacion)
      .where(eq(catalogo_tipos_identificacion.activo, true));
  }

  async findDocumentosSustento() {
    return this.db.orm
      .select({
        codigo: catalogo_documentos_sustento.codigo,
        descripcion: catalogo_documentos_sustento.descripcion,
      })
      .from(catalogo_documentos_sustento)
      .where(eq(catalogo_documentos_sustento.activo, true));
  }

  async findMotivosTraslado() {
    return this.db.orm
      .select({
        codigo: catalogo_motivos_traslado.codigo,
        descripcion: catalogo_motivos_traslado.descripcion,
      })
      .from(catalogo_motivos_traslado)
      .where(eq(catalogo_motivos_traslado.activo, true));
  }
}
