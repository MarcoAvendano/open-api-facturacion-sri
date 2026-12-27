import { readFileSync } from 'fs';
import { join } from 'path';
import type { ConfigService } from '@nestjs/config';
import type { Cache } from 'cache-manager';
import { RideService } from '../../src/modules/sri/services';
import { SriRepositoryService } from '../../src/modules/sri/services/sri-repository.service';
import type { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import type { PdfService } from '../../src/modules/pdf/pdf.service';
import type { TemplateService } from '../../src/modules/template/template.service';
import {
  CEDULA,
  RUC,
  crearAppEmision,
  cuerpos,
  sembrarEmisor,
  type AppEmision,
  type TipoEmitido,
} from './emision-app';
import { connectTestDatabase, type TestDatabase } from './connect';

type Datos = Record<string, unknown>;
const PLANTILLA = join(__dirname, '../../templates/ride.html');

describe('datos del RIDE', () => {
  let db: TestDatabase;
  let t: AppEmision;
  let ride: RideService;
  const generatePDF = jest.fn();

  beforeAll(async () => {
    db = await connectTestDatabase();
    t = await crearAppEmision(db);
    ride = new RideService(
      { generatePDF } as unknown as PdfService,
      { findTemplate: () => PLANTILLA } as unknown as TemplateService,
      new SriRepositoryService(
        db,
        { get: () => undefined } as unknown as ConfigService,
        {} as Cache,
      ),
      { findLogo: () => undefined } as unknown as EmisoresRepository,
    );
  });

  afterAll(() => t.app.close());

  beforeEach(async () => {
    generatePDF.mockReset().mockResolvedValue(Buffer.from('pdf'));
    await sembrarEmisor(db);
  });

  /** Emite el comprobante y devuelve lo que recibe la plantilla. */
  const datos = async (tipo: TipoEmitido, extra: object = {}) => {
    const res = await t.emitir(tipo, extra).expect(201);
    const { claveAcceso } = res.body as { claveAcceso: string };
    await ride.generarRide(claveAcceso);
    // Como viaja a Carbone: sin las claves ausentes
    const [[data]] = generatePDF.mock.calls as [[Datos]];
    return JSON.parse(JSON.stringify(data)) as Datos;
  };

  it('factura: desglosa las tarifas y muestra datos opcionales', async () => {
    await db.query(
      `UPDATE emisores SET agente_retencion = '12', contribuyente_rimpe = true,
         contribuyente_especial = '5368'`,
    );
    const [linea] = cuerpos.factura.detalles;
    const impuesto = (codigoPorcentaje: string, tarifa: number) => [
      {
        codigo: '2',
        codigoPorcentaje,
        tarifa,
        baseImponible: 10,
        valor: tarifa / 10,
      },
    ];
    const data = await datos('factura', {
      guiaRemision: '001-001-000000009',
      propina: 1,
      detalles: [
        {
          ...linea,
          cantidad: 0.125,
          precioUnitario: 80.123456,
          detallesAdicionales: [{ nombre: 'Lote', valor: 'A1' }],
        },
        { ...linea, impuestos: impuesto('5', 5) },
        { ...linea, impuestos: impuesto('0', 0) },
      ],
      pagos: [{ formaPago: '20', total: 33, plazo: 30, unidadTiempo: 'dias' }],
    });

    expect(data).toMatchObject({
      tipoComprobanteDescripcion: 'Factura',
      fechaEmisionFormato: '07/02/2026',
      contribuyenteEspecial: '5368',
      agenteRetencion: '12',
      regimen: 'CONTRIBUYENTE RÉGIMEN RIMPE',
      guiaRemision: '001-001-000000009',
      identificacionComprador: CEDULA,
      pagos: [{ totalFormato: '$33.00', plazoFormato: '30 dias' }],
    });
    const lineas = data.detalles as Datos[];
    expect(lineas.find((d) => d.cantidadFormato === '0.125')).toMatchObject({
      codigoPrincipal: 'P-1',
      codigoAuxiliar: 'AUX',
      precioUnitarioFormato: '$80.123456',
      detallesAdicionales: [{ nombre: 'Lote', valor: 'A1' }],
    });
    const desglose = (data.desglose as Datos[]).map((f) => f.descripcion);
    expect(desglose).toEqual([
      'Subtotal 15%',
      'Subtotal 5%',
      'Subtotal 0%',
      'Subtotal No objeto de IVA',
      'Subtotal Exento de IVA',
      'Subtotal sin impuestos',
      'Total Descuento',
      'IVA 15%',
      'IVA 5%',
      'Propina',
    ]);
    for (const ausente of ['motivos', 'retenciones', 'destinatarios'])
      expect(data).not.toHaveProperty(ausente);
  });

  it('factura simple: importes del desglose', async () => {
    const data = await datos('factura');
    expect(data.desglose).toEqual([
      { descripcion: 'Subtotal 15%', valorFormato: '$10.00' },
      { descripcion: 'Subtotal 0%', valorFormato: '$0.00' },
      { descripcion: 'Subtotal No objeto de IVA', valorFormato: '$0.00' },
      { descripcion: 'Subtotal Exento de IVA', valorFormato: '$0.00' },
      { descripcion: 'Subtotal sin impuestos', valorFormato: '$10.00' },
      { descripcion: 'Total Descuento', valorFormato: '$0.00' },
      { descripcion: 'IVA 15%', valorFormato: '$1.50' },
    ]);
    expect(data).toMatchObject({
      totalFormato: '$11.50',
      agenteRetencion: '',
      regimen: '',
    });
  });

  it('nota de crédito: documento modificado, motivo y tarifa sin guardar', async () => {
    const data = await datos('nota-credito');
    expect(data).toMatchObject({
      modificado: {
        documento: 'Factura 001-001-000000001',
        fecha: '01/02/2026',
      },
      motivo: 'Devolución',
      detalles: [{ descripcion: 'Servicio' }],
    });
    expect(data.desglose).toContainEqual({
      descripcion: 'IVA 15%',
      valorFormato: '$1.50',
    });
    expect(data).not.toHaveProperty('destinatarios');
  });

  it('nota de débito: razones con su valor', async () => {
    const data = await datos('nota-debito');
    expect(data).toMatchObject({
      modificado: { documento: 'Factura 001-001-000000001' },
      motivos: [{ razon: 'Interés', valorFormato: '$10.00' }],
      totalFormato: '$11.50',
    });
    expect(data).not.toHaveProperty('detalles');
    expect(data.desglose).not.toContainEqual(
      expect.objectContaining({ descripcion: 'Total Descuento' }),
    );
  });

  it('retención: período fiscal, sustento y total retenido', async () => {
    const data = await datos('retencion');
    expect(data).toMatchObject({
      periodoFiscal: '02/2026',
      razonSocialComprador: 'Juan Pérez',
      retenciones: [
        {
          documento: 'Factura',
          numero: '001-001-000000001',
          fecha: '01/02/2026',
          impuesto: 'RENTA',
          codigoRetencion: '303',
          baseImponibleFormato: '$10.00',
          porcentajeFormato: '10.00',
          valorFormato: '$1.00',
        },
      ],
      totalRetenidoFormato: '$1.00',
    });
    expect(data).not.toHaveProperty('desglose');
  });

  it('guía: transportista, destinatarios e ítems', async () => {
    const [destinatario] = cuerpos['guia-remision'].destinatarios;
    const data = await datos('guia-remision', {
      destinatarios: [
        {
          ...destinatario,
          ruta: 'Quito - Loja',
          codEstabDestino: '002',
          docAduaneroUnico: 'DAU-1',
          codDocSustento: '01',
          numDocSustento: '001-001-000000001',
          numAutDocSustento: '1'.repeat(49),
          fechaEmisionDocSustento: '01/02/2026',
        },
        { ...destinatario, razonSocialDestinatario: 'Ana' },
      ],
    });
    expect(data).toMatchObject({
      transportista: {
        identificacion: RUC,
        razonSocial: 'T',
        placa: 'ABC-1234',
        dirPartida: 'Quito',
        fechaInicio: '07/02/2026',
        fechaFin: '08/02/2026',
      },
    });
    expect(data.destinatarios).toHaveLength(2);
    expect(data.destinatarios).toContainEqual({
      razonSocial: 'Juan',
      identificacion: CEDULA,
      direccion: 'Quito',
      email: '',
      motivo: 'Venta',
      ruta: 'Quito - Loja',
      establecimiento: '002',
      documentoAduanero: 'DAU-1',
      documento: 'Factura 001-001-000000001',
      fechaDocumento: '01/02/2026',
      autorizacionDocumento: '1'.repeat(49),
      detalles: [
        {
          codigo: 'P-1',
          codigoAdicional: '',
          descripcion: 'x',
          cantidadFormato: '1.00',
        },
      ],
    });
    expect(data).not.toHaveProperty('desglose');
    expect(data).not.toHaveProperty('detalles');
  });

  it('cada etiqueta de la plantilla tiene su dato', async () => {
    const claves = new Set<string>([
      'logo',
      'logo.src',
      'logo.ancho',
      'logo.alto',
    ]);
    const recorrer = (valor: unknown, ruta: string): void => {
      if (Array.isArray(valor)) return valor.forEach((v) => recorrer(v, ruta));
      if (ruta) claves.add(ruta);
      if (valor && typeof valor === 'object')
        for (const [k, v] of Object.entries(valor))
          recorrer(v, ruta ? `${ruta}.${k}` : k);
    };
    for (const tipo of Object.keys(cuerpos) as TipoEmitido[]) {
      generatePDF.mockClear();
      const adicional = [{ nombre: 'Lote', valor: 'A1' }];
      recorrer(
        await datos(tipo, {
          infoAdicional: adicional,
          ...(tipo === 'factura' && {
            detalles: [
              {
                ...cuerpos.factura.detalles[0],
                detallesAdicionales: adicional,
              },
            ],
          }),
        }),
        '',
      );
    }
    const html = readFileSync(PLANTILLA, 'utf8');
    expect(html).not.toContain('{{');
    const etiquetas = [...html.matchAll(/\{d\.([^:}]+)/g)].map(([, ruta]) =>
      ruta.replace(/\[i(\+1)?\]/g, ''),
    );
    expect(etiquetas.length).toBeGreaterThan(40);
    expect(etiquetas.filter((e) => !claves.has(e))).toEqual([]);
  });
});
