import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EmisoresRepository } from '../../emisores/emisores.repository';
import { ajustarLogo } from '../../emisores/logo';
import { PdfService } from '../../pdf/pdf.service';
import { TemplateService } from '../../template/template.service';
import {
  SriRepositoryService,
  type ComprobanteConDetalles,
  type DestinatarioConDetalles,
  type DetalleAdicionalResumen,
  type DetalleResumen,
  type ImpuestoResumen,
  type InfoAdicionalResumen,
  type MotivoResumen,
  type PagoResumen,
  type TotalResumen,
} from './sri-repository.service';
import { TIPO_COMPROBANTE_DESCRIPCIONES } from '../constants';
import {
  Ambiente,
  TipoComprobante,
  TipoEmision,
  TipoIdentificacion,
} from '../constants/sri.enums';
import type { ComprobanteRetencionesSelect } from '../../../database/schema';

type AnyRecord = Record<string, any>;

/** Filas propias de cada tipo; lo que no aplica queda sin definir. */
type FilasPorTipo = {
  detallesAdicionales: DetalleAdicionalResumen[];
  motivos?: MotivoResumen[];
  retenciones?: ComprobanteRetencionesSelect[];
  destinatarios?: DestinatarioConDetalles[];
};

/** Código de impuesto IVA, ICE e IRBPNR */
const IVA = '2';
const ICE = '3';
const IRBPNR = '5';

/** Tarifa de cada código de porcentaje de IVA gravado */
const TARIFAS_IVA: Record<string, number> = {
  '2': 12,
  '3': 14,
  '4': 15,
  '5': 5,
  '10': 13,
};

/** Códigos de porcentaje de IVA sin tarifa gravada */
const SUBTOTALES_SIN_IVA = [
  ['0', 'Subtotal 0%'],
  ['6', 'Subtotal No objeto de IVA'],
  ['7', 'Subtotal Exento de IVA'],
];

const IMPUESTOS_RETENIDOS: Record<string, string> = {
  '1': 'RENTA',
  '2': 'IVA',
  '6': 'ISD',
};

@Injectable()
export class RideService {
  private readonly logger = new Logger(RideService.name);
  private static readonly RIDE_TEMPLATE_ID = 'ride';

  constructor(
    private readonly pdfService: PdfService,
    private readonly templateService: TemplateService,
    private readonly repository: SriRepositoryService,
    private readonly emisoresRepository: EmisoresRepository,
  ) {}

  /**
   * Genera el RIDE (PDF) de un comprobante por su clave de acceso
   */
  async generarRide(claveAcceso: string): Promise<Buffer> {
    this.logger.log(`Generando RIDE para clave: ${claveAcceso}`);

    const comprobante =
      await this.repository.findComprobanteConDetalles(claveAcceso);
    if (!comprobante) {
      throw new NotFoundException(`Comprobante ${claveAcceso} no encontrado`);
    }

    const tipo = comprobante.tipo_comprobante as TipoComprobante;
    const esGuia = tipo === TipoComprobante.GUIA_REMISION;
    const esRetencion = tipo === TipoComprobante.COMPROBANTE_RETENCION;
    const esNotaDebito = tipo === TipoComprobante.NOTA_DEBITO;
    const conDetalles = !esGuia && !esRetencion && !esNotaDebito;

    const detalles = conDetalles
      ? await this.repository.findDetallesByComprobanteId(comprobante.id)
      : [];
    const totales = await this.repository.findTotalesByComprobanteId(
      comprobante.id,
    );
    const impuestos = conDetalles
      ? await this.repository.findImpuestosByComprobanteId(comprobante.id)
      : [];
    const pagos = await this.repository.findPagosByComprobanteId(
      comprobante.id,
    );
    const infoAdicional =
      await this.repository.findInfoAdicionalByComprobanteId(comprobante.id);

    const filas: FilasPorTipo = {
      detallesAdicionales: conDetalles
        ? await this.repository.findDetallesAdicionalesByComprobanteId(
            comprobante.id,
          )
        : [],
      motivos: esNotaDebito
        ? await this.repository.findMotivosByComprobanteId(comprobante.id)
        : undefined,
      retenciones: esRetencion
        ? await this.repository.findRetencionesByComprobanteId(comprobante.id)
        : undefined,
      destinatarios: esGuia
        ? await this.repository.findDestinatariosByComprobanteId(comprobante.id)
        : undefined,
    };

    const rideData = this.mapComprobanteToRideData(
      comprobante,
      detalles,
      totales,
      impuestos,
      pagos,
      infoAdicional,
      filas,
    );

    const templatePath = this.templateService.findTemplate(
      RideService.RIDE_TEMPLATE_ID,
    );

    const logo = await this.logoParaRide(comprobante.emisor_id);

    // El diseño HTML usa flex: necesita Chrome, no LibreOffice
    return this.pdfService.generatePDF(
      logo ? { ...rideData, logo } : rideData,
      templatePath,
      templatePath.toLowerCase().endsWith('.html')
        ? { converter: 'C' }
        : undefined,
    );
  }

  /** Sin logo, o con uno cuyas medidas no se leen, el RIDE sale sin él. */
  private async logoParaRide(emisorId: string): Promise<AnyRecord | undefined> {
    const fila = await this.emisoresRepository.findLogo(emisorId);
    if (!fila?.logo || !fila.logo_tipo) return undefined;

    const medidas = ajustarLogo(fila.logo, 180, 60);
    if (!medidas) return undefined;

    return {
      src: `data:${fila.logo_tipo};base64,${fila.logo.toString('base64')}`,
      ...medidas,
    };
  }

  /**
   * Mapea los datos del comprobante al formato requerido por el template RIDE
   */

  private mapComprobanteToRideData(
    comprobante: ComprobanteConDetalles,
    detalles: DetalleResumen[],
    totales: TotalResumen[],
    impuestos: ImpuestoResumen[],
    pagos: PagoResumen[],
    infoAdicional: InfoAdicionalResumen[],
    filas: FilasPorTipo,
  ): AnyRecord {
    const ambienteDesc =
      (comprobante.ambiente as Ambiente) === Ambiente.PRODUCCION
        ? 'PRODUCCI\u00d3N'
        : 'PRUEBAS';

    const tipoEmisionDesc =
      comprobante.tipo_emision === TipoEmision.CONTINGENCIA
        ? 'CONTINGENCIA'
        : 'NORMAL';

    const tipoCompDesc =
      TIPO_COMPROBANTE_DESCRIPCIONES[comprobante.tipo_comprobante] ||
      comprobante.tipo_comprobante;

    const subtotal = parseFloat(comprobante.subtotal ?? '') || 0;
    const totalDescuento = parseFloat(comprobante.total_descuento ?? '') || 0;
    const totalImpuestos = parseFloat(comprobante.total_impuestos ?? '') || 0;
    const total = parseFloat(comprobante.total ?? '') || 0;
    const propina = parseFloat(comprobante.propina ?? '') || 0;
    const moneda =
      comprobante.moneda === 'DOLAR' ? 'USD' : comprobante.moneda || 'USD';

    // Group impuestos by detalle_id for embedding in detalles

    const impuestosByDetalle: Record<string, object[]> = {};
    for (const imp of impuestos) {
      const key = imp.comprobante_detalle_id;
      if (!impuestosByDetalle[key]) impuestosByDetalle[key] = [];
      impuestosByDetalle[key].push({
        codigo: imp.codigo || '',
        codigoPorcentaje: imp.codigo_porcentaje || '',
        tarifa: parseFloat(imp.tarifa ?? '') || 0,
        baseImponibleFormato: this.formatMoneda(
          parseFloat(imp.base_imponible ?? '') || 0,
          moneda,
        ),
        valorFormato: this.formatMoneda(
          parseFloat(imp.valor ?? '') || 0,
          moneda,
        ),
      });
    }

    return {
      // Emisor
      rucEmisor: comprobante.ruc_emisor || '',
      razonSocialEmisor: comprobante.razon_social_emisor || '',
      nombreComercial: comprobante.nombre_comercial || '',
      direccionMatriz: comprobante.direccion_matriz || '',
      direccionEstablecimiento:
        comprobante.direccion_establecimiento ||
        comprobante.direccion_matriz ||
        '',
      obligadoContabilidad:
        String(comprobante.obligado_contabilidad) === 'true' ? 'SI' : 'NO',
      contribuyenteEspecial: comprobante.contribuyente_especial || '',
      agenteRetencion: this.formatAgenteRetencion(comprobante.agente_retencion),
      contribuyenteRimpe:
        String(comprobante.contribuyente_rimpe) === 'true' ? 'SI' : '',
      regimen:
        String(comprobante.contribuyente_rimpe) === 'true'
          ? 'CONTRIBUYENTE RÉGIMEN RIMPE'
          : '',

      // Comprobante
      tipoComprobanteDescripcion: tipoCompDesc,
      ambienteDescripcion: ambienteDesc,
      tipoEmisionDescripcion: tipoEmisionDesc,
      establecimiento: comprobante.establecimiento || '',
      puntoEmision: comprobante.punto_emision || '',
      secuencial: comprobante.secuencial || '',
      numeroComprobante: `${comprobante.establecimiento || ''}-${comprobante.punto_emision || ''}-${comprobante.secuencial || ''}`,
      fechaEmisionFormato: this.formatSoloFecha(comprobante.fecha_emision),
      claveAcceso: comprobante.clave_acceso || '',
      estado: comprobante.estado || '',
      numAutorizacion: comprobante.num_autorizacion || '',
      fechaAutorizacionFormato: this.formatFecha(
        comprobante.fecha_autorizacion,
      ),

      // Comprador
      razonSocialComprador: comprobante.razon_social_comprador || '',
      identificacionComprador: comprobante.identificacion_comprador || '',
      tipoIdentificacionComprador: this.getTipoIdentificacionDesc(
        comprobante.receptor_tipo_identificacion,
      ),
      receptorDireccion: comprobante.receptor_direccion || '',
      receptorEmail: comprobante.receptor_email || '',
      receptorTelefono: comprobante.receptor_telefono || '',

      // Totales
      subtotalFormato: this.formatMoneda(subtotal, moneda),
      totalDescuentoFormato: this.formatMoneda(totalDescuento, moneda),
      totalImpuestosFormato: this.formatMoneda(totalImpuestos, moneda),
      propinaFormato: this.formatMoneda(propina, moneda),
      totalFormato: this.formatMoneda(total, moneda),
      moneda,

      // Datos propios de cada tipo (las claves que no aplican no viajan)
      ...this.mapDatosPorTipo(comprobante, detalles, totales, filas, moneda),
      tieneInfoAdicional:
        comprobante.receptor_email ||
        comprobante.receptor_telefono ||
        infoAdicional?.length ||
        pagos.length
          ? 'SI'
          : undefined,

      // Detalles (items) con impuestos embebidos
      detalles: this.tieneDetalles(comprobante.tipo_comprobante)
        ? detalles.map((d) => ({
            codigoPrincipal: d.codigo_principal || '',
            codigoAuxiliar: d.codigo_auxiliar || '',
            descripcion: d.descripcion || '',
            cantidadFormato: this.formatPreciso(d.cantidad),
            precioUnitarioFormato: `${moneda === 'USD' ? '$' : ''}${this.formatPreciso(d.precio_unitario)}`,
            detallesAdicionales: filas.detallesAdicionales
              .filter((a) => a.comprobante_detalle_id === d.id)
              .map((a) => ({ nombre: a.nombre, valor: a.valor })),
            descuentoFormato: this.formatMoneda(
              parseFloat(d.descuento ?? '') || 0,
              moneda,
            ),
            subtotalFormato: this.formatMoneda(
              parseFloat(d.subtotal ?? '') || 0,
              moneda,
            ),
            impuestos: impuestosByDetalle[d.id] || [],
          }))
        : undefined,

      // Totales agrupados (impuestos)
      totales: totales.map((t) => ({
        codigo: t.codigo || '',
        descripcion: this.getImpuestoDescripcionConTarifa(
          t.codigo,
          t.codigo_porcentaje,
        ),
        codigoPorcentaje: t.codigo_porcentaje || '',
        tarifa: parseFloat(t.tarifa ?? '') || 0,
        baseImponibleFormato: this.formatMoneda(
          parseFloat(t.base_imponible ?? '') || 0,
          moneda,
        ),
        valorFormato: this.formatMoneda(parseFloat(t.valor ?? '') || 0, moneda),
      })),

      // Pagos
      pagos: pagos.map((p) => ({
        formaPago: p.forma_pago || '',
        formaPagoDescripcion: this.getFormaPagoDescripcion(p.forma_pago),
        totalFormato: this.formatMoneda(parseFloat(p.total ?? '') || 0, moneda),
        plazo: p.plazo ? String(p.plazo) : '',
        plazoFormato: p.plazo
          ? `${p.plazo} ${p.unidad_tiempo || ''}`.trim()
          : '',
        unidadTiempo: p.unidad_tiempo || '',
      })),

      // Info adicional
      infoAdicional: (infoAdicional || []).map((ia) => ({
        nombre: ia.nombre || '',
        valor: ia.valor || '',
      })),
    };
  }

  /** La nota de débito, la guía y la retención no tienen líneas. */
  private tieneDetalles(tipo: string): boolean {
    return !(
      [
        TipoComprobante.NOTA_DEBITO,
        TipoComprobante.GUIA_REMISION,
        TipoComprobante.COMPROBANTE_RETENCION,
      ] as string[]
    ).includes(tipo);
  }

  private mapDatosPorTipo(
    comprobante: ComprobanteConDetalles,
    detalles: DetalleResumen[],
    totales: TotalResumen[],
    filas: FilasPorTipo,
    moneda: string,
  ): AnyRecord {
    const tipo = comprobante.tipo_comprobante as TipoComprobante;
    const dinero = (valor: string | null) =>
      this.formatMoneda(parseFloat(valor ?? '') || 0, moneda);
    const conDesglose =
      tipo !== TipoComprobante.GUIA_REMISION &&
      tipo !== TipoComprobante.COMPROBANTE_RETENCION;
    const modificaOtro =
      tipo === TipoComprobante.NOTA_CREDITO ||
      tipo === TipoComprobante.NOTA_DEBITO;

    return {
      desglose: conDesglose
        ? this.desglosar(comprobante, detalles, totales, moneda)
        : undefined,
      guiaRemision:
        tipo === TipoComprobante.FACTURA
          ? comprobante.guia_remision || ''
          : undefined,
      periodoFiscal: comprobante.periodo_fiscal || undefined,
      modificado: modificaOtro
        ? {
            documento: `${this.nombreDocumento(comprobante.doc_modificado_tipo)} ${this.formatNumeroDocumento(comprobante.doc_modificado_numero)}`,
            fecha: this.formatSoloFecha(comprobante.doc_modificado_fecha),
          }
        : undefined,
      motivo:
        tipo === TipoComprobante.NOTA_CREDITO
          ? comprobante.motivo || ''
          : undefined,
      motivos: filas.motivos?.map((m) => ({
        razon: m.razon,
        valorFormato: dinero(m.valor),
      })),
      retenciones: filas.retenciones?.map((r) => ({
        documento: this.nombreDocumento(r.cod_doc_sustento),
        numero: this.formatNumeroDocumento(r.num_doc_sustento),
        fecha: this.formatSoloFecha(r.fecha_emision_doc_sustento),
        impuesto: IMPUESTOS_RETENIDOS[r.codigo] || r.codigo,
        codigoRetencion: r.codigo_retencion,
        baseImponibleFormato: dinero(r.base_imponible),
        porcentajeFormato: (
          parseFloat(r.porcentaje_retener ?? '') || 0
        ).toFixed(2),
        valorFormato: dinero(r.valor_retenido),
      })),
      totalRetenidoFormato: filas.retenciones
        ? this.formatMoneda(
            this.sumar(filas.retenciones.map((r) => r.valor_retenido)),
            moneda,
          )
        : undefined,
      transportista:
        tipo === TipoComprobante.GUIA_REMISION
          ? {
              identificacion: comprobante.ruc_transportista || '',
              razonSocial: comprobante.razon_social_transportista || '',
              placa: comprobante.placa || '',
              dirPartida: comprobante.dir_partida || '',
              fechaInicio: this.formatSoloFecha(
                comprobante.fecha_ini_transporte,
              ),
              fechaFin: this.formatSoloFecha(comprobante.fecha_fin_transporte),
            }
          : undefined,
      destinatarios: filas.destinatarios?.map((d) => ({
        razonSocial: d.razon_social_destinatario,
        identificacion: d.identificacion_destinatario,
        direccion: d.dir_destinatario || '',
        email: d.email_destinatario || '',
        motivo: d.motivo_traslado || '',
        ruta: d.ruta || '',
        establecimiento: d.cod_estab_destino || '',
        documentoAduanero: d.doc_aduanero_unico || '',
        documento: d.num_doc_sustento
          ? `${this.nombreDocumento(d.cod_doc_sustento)} ${this.formatNumeroDocumento(d.num_doc_sustento)}`.trim()
          : '',
        fechaDocumento: this.formatSoloFecha(d.fecha_emision_doc_sustento),
        autorizacionDocumento: d.num_aut_doc_sustento || '',
        detalles: d.detalles.map((item) => ({
          codigo: item.codigo_interno,
          codigoAdicional: item.codigo_adicional || '',
          descripcion: item.descripcion,
          cantidadFormato: this.formatPreciso(item.cantidad),
        })),
      })),
    };
  }

  /** Filas del cuadro de totales de factura y notas, sin el valor total. */
  private desglosar(
    comprobante: ComprobanteConDetalles,
    detalles: DetalleResumen[],
    totales: TotalResumen[],
    moneda: string,
  ): { descripcion: string; valorFormato: string }[] {
    const fila = (descripcion: string, valor: number) => ({
      descripcion,
      valorFormato: this.formatMoneda(valor, moneda),
    });
    const iva = totales.filter((t) => t.codigo === IVA);
    const gravadas = iva
      .filter(
        (t) => !SUBTOTALES_SIN_IVA.some(([c]) => c === t.codigo_porcentaje),
      )
      .map((t) => {
        // Las notas guardan la tarifa en NULL y el código 8 es diferenciado
        const tarifa =
          TARIFAS_IVA[t.codigo_porcentaje] ?? (parseFloat(t.tarifa ?? '') || 0);
        return {
          ...t,
          tarifa,
          etiqueta: tarifa ? `${tarifa}%` : 'Diferenciado',
        };
      })
      .sort((a, b) => b.tarifa - a.tarifa);
    const impuesto = (codigo: string, nombre: string) => {
      const filas = totales.filter((t) => t.codigo === codigo);
      return filas.length
        ? [fila(nombre, this.sumar(filas.map((t) => t.valor)))]
        : [];
    };
    const tipo = comprobante.tipo_comprobante as TipoComprobante;
    const propina = parseFloat(comprobante.propina ?? '') || 0;
    // La nota de crédito guarda el total en 0: se suman sus líneas
    const descuento =
      tipo === TipoComprobante.NOTA_CREDITO
        ? this.sumar(detalles.map((d) => d.descuento))
        : parseFloat(comprobante.total_descuento ?? '') || 0;

    return [
      ...gravadas.map((t) =>
        fila(`Subtotal ${t.etiqueta}`, this.sumar([t.base_imponible])),
      ),
      ...SUBTOTALES_SIN_IVA.map(([codigo, nombre]) =>
        fila(
          nombre,
          this.sumar(
            iva
              .filter((t) => t.codigo_porcentaje === codigo)
              .map((t) => t.base_imponible),
          ),
        ),
      ),
      fila('Subtotal sin impuestos', this.sumar([comprobante.subtotal])),
      ...(tipo === TipoComprobante.NOTA_DEBITO
        ? []
        : [fila('Total Descuento', descuento)]),
      ...impuesto(ICE, 'ICE'),
      ...gravadas.map((t) => fila(`IVA ${t.etiqueta}`, this.sumar([t.valor]))),
      ...impuesto(IRBPNR, 'IRBPNR'),
      ...(propina > 0 ? [fila('Propina', propina)] : []),
    ];
  }

  /** Suma columnas `numeric`, que llegan como texto. */
  private sumar(valores: (string | null | undefined)[]): number {
    return valores.reduce((s, v) => s + (parseFloat(v ?? '') || 0), 0);
  }

  private nombreDocumento(codigo: string | null | undefined): string {
    if (!codigo) return '';
    return TIPO_COMPROBANTE_DESCRIPCIONES[codigo] || `Documento ${codigo}`;
  }

  /** 15 dígitos seguidos se muestran como 001-001-000000001. */
  private formatNumeroDocumento(numero: string | null | undefined): string {
    return (numero || '').replace(/^(\d{3})(\d{3})(\d{9})$/, '$1-$2-$3');
  }

  /** El agente de retención guarda el número de su resolución. */
  private formatAgenteRetencion(
    valor: string | boolean | null | undefined,
  ): string {
    const texto = String(valor ?? '');
    if (texto === 'false') return '';
    return texto === 'true' ? 'SI' : texto;
  }

  /**
   * DD/MM/YYYY. Una columna `date` llega como texto y no se convierte a
   * `Date`, que la correría un día al oeste de UTC.
   */
  private formatSoloFecha(fecha: Date | string | null | undefined): string {
    const partes =
      typeof fecha === 'string' && /^(\d{4})-(\d{2})-(\d{2})/.exec(fecha);
    if (partes) return `${partes[3]}/${partes[2]}/${partes[1]}`;
    return this.formatFecha(fecha).slice(0, 10);
  }

  /**
   * Formatea una fecha al formato DD/MM/YYYY HH:mm:ss
   */
  private formatFecha(fecha: Date | string | null | undefined): string {
    if (!fecha) return '';
    try {
      const date = new Date(fecha);
      if (isNaN(date.getTime())) return fecha as string;
      const dd = String(date.getDate()).padStart(2, '0');
      const mm = String(date.getMonth() + 1).padStart(2, '0');
      const yyyy = date.getFullYear();
      const hh = String(date.getHours()).padStart(2, '0');
      const min = String(date.getMinutes()).padStart(2, '0');
      const ss = String(date.getSeconds()).padStart(2, '0');
      return `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss}`;
    } catch {
      return fecha as string;
    }
  }

  /**
   * Formatea un valor monetario
   */
  private formatMoneda(valor: number, moneda: string = 'USD'): string {
    const simbolo = moneda === 'USD' ? '$' : '';
    return `${simbolo}${valor.toFixed(2)}`;
  }

  /**
   * Cantidad o precio unitario: de 2 a 6 decimales, según los guardados
   */
  private formatPreciso(valor: string | null | undefined): string {
    return (parseFloat(valor ?? '') || 0)
      .toFixed(6)
      .replace(/(\.\d\d\d*?)0+$/, '$1');
  }

  /**
   * Descripción del impuesto según código SRI
   */
  private getImpuestoDescripcion(codigo: string): string {
    const descripciones: Record<string, string> = {
      '2': 'IVA',
      '3': 'ICE',
      '5': 'IRB',
    };
    return descripciones[codigo] || 'IMP';
  }

  /**
   * Descripción del impuesto con tarifa según código y códigoPorcentaje
   */
  private getImpuestoDescripcionConTarifa(
    codigo: string,
    codigoPorcentaje: string,
  ): string {
    const baseDesc = this.getImpuestoDescripcion(codigo);
    if (codigo === '2') {
      const tarifas: Record<string, string> = {
        '0': 'IVA 0%',
        '2': 'IVA 12%',
        '3': 'IVA 14%',
        '4': 'IVA 15%',
        '5': 'IVA 5%',
        '6': 'No Objeto de Impuesto',
        '7': 'Exento de IVA',
        '8': 'IVA Diferenciado',
      };
      return tarifas[codigoPorcentaje] || baseDesc;
    }
    return baseDesc;
  }

  /**
   * Descripción del tipo de identificación según código SRI
   */
  private getTipoIdentificacionDesc(codigo: string | null | undefined): string {
    if (!codigo) return '';
    const descripciones: Record<string, string> = {
      [TipoIdentificacion.RUC]: 'RUC',
      [TipoIdentificacion.CEDULA]: 'CÉDULA',
      [TipoIdentificacion.PASAPORTE]: 'PASAPORTE',
      [TipoIdentificacion.CONSUMIDOR_FINAL]: 'CONSUMIDOR FINAL',
      [TipoIdentificacion.IDENTIFICACION_EXTERIOR]: 'IDENTIFICACIÓN EXTERIOR',
      [TipoIdentificacion.PLACA]: 'PLACA',
    };
    return descripciones[codigo] || codigo;
  }

  /**
   * Descripción de la forma de pago según código SRI
   */
  private getFormaPagoDescripcion(codigo: string | null | undefined): string {
    if (!codigo) return '';
    const descripciones: Record<string, string> = {
      '01': 'SIN UTILIZACIÓN DEL SISTEMA FINANCIERO',
      '15': 'COMPENSACIÓN DE DEUDAS',
      '16': 'TARJETA DE DÉBITO',
      '17': 'DINERO ELECTRÓNICO',
      '18': 'TARJETA PREPAGO',
      '19': 'TARJETA DE CRÉDITO',
      '20': 'OTROS CON UTILIZACIÓN DEL SISTEMA FINANCIERO',
      '21': 'ENDOSO DE TÍTULOS',
    };
    return descripciones[codigo] || codigo;
  }
}
