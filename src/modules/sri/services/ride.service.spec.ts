import { Test } from '@nestjs/testing';
import { PdfService } from '../../pdf/pdf.service';
import { TemplateService } from '../../template/template.service';
import { EmisoresRepository } from '../../emisores/emisores.repository';
import { RideService } from './ride.service';
import { SriRepositoryService } from './sri-repository.service';

describe('RideService', () => {
  it('imprime el subtotal de cada línea', async () => {
    const generatePDF = jest.fn().mockResolvedValue(Buffer.from('pdf'));
    const linea = {
      codigo_principal: 'P1',
      codigo_auxiliar: null,
      descripcion: 'Producto',
      cantidad: '2.000000',
      precio_unitario: '10.500000',
      descuento: '1.00',
    };
    const module = await Test.createTestingModule({
      providers: [
        RideService,
        { provide: PdfService, useValue: { generatePDF } },
        { provide: TemplateService, useValue: { findTemplate: () => 'ride' } },
        {
          provide: EmisoresRepository,
          useValue: { findLogo: () => undefined },
        },
        {
          provide: SriRepositoryService,
          useValue: {
            findComprobanteConDetalles: () => ({ id: 'c', moneda: 'DOLAR' }),
            findDetallesByComprobanteId: () => [
              { ...linea, id: 'd1', subtotal: '20.00' },
              { ...linea, id: 'd2', subtotal: '1234.56' },
              { ...linea, id: 'd3', subtotal: '0.00' },
            ],
            findTotalesByComprobanteId: () => [],
            findImpuestosByComprobanteId: () => [],
            findPagosByComprobanteId: () => [],
            findInfoAdicionalByComprobanteId: () => [],
            findDetallesAdicionalesByComprobanteId: () => [],
          },
        },
      ],
    }).compile();

    await expect(module.get(RideService).generarRide('clave')).resolves.toEqual(
      Buffer.from('pdf'),
    );

    const [[data, template]] = generatePDF.mock.calls as [
      [{ detalles: { subtotalFormato: string }[] }, string],
    ];
    expect(template).toBe('ride');
    expect(data.detalles.map((d) => d.subtotalFormato)).toEqual([
      '$20.00',
      '$1234.56',
      '$0.00',
    ]);
  });

  /** Datos que recibe la plantilla para un emisor con ese logo. */
  const datosCon = async (logo?: {
    logo: Buffer | null;
    logo_tipo: string | null;
  }) => {
    const generatePDF = jest.fn().mockResolvedValue(Buffer.from('pdf'));
    const findLogo = jest.fn().mockResolvedValue(logo);
    const module = await Test.createTestingModule({
      providers: [
        RideService,
        { provide: PdfService, useValue: { generatePDF } },
        { provide: TemplateService, useValue: { findTemplate: () => 'ride' } },
        { provide: EmisoresRepository, useValue: { findLogo } },
        {
          provide: SriRepositoryService,
          useValue: {
            findComprobanteConDetalles: () => ({ id: 'c', emisor_id: 'e' }),
            findDetallesByComprobanteId: () => [],
            findTotalesByComprobanteId: () => [],
            findImpuestosByComprobanteId: () => [],
            findPagosByComprobanteId: () => [],
            findInfoAdicionalByComprobanteId: () => [],
            findDetallesAdicionalesByComprobanteId: () => [],
          },
        },
      ],
    }).compile();
    await module.get(RideService).generarRide('clave');
    expect(findLogo).toHaveBeenCalledWith('e');
    const [[data]] = generatePDF.mock.calls as [[Record<string, unknown>]];
    return data;
  };

  it.each([
    ['templates/ride.html', { converter: 'C' }],
    ['templates/RIDE.HTML', { converter: 'C' }],
    ['templates/ride.docx', undefined],
    ['templates/ride.odt', undefined],
  ])('con la plantilla %s envía las opciones %j', async (ruta, opciones) => {
    const generatePDF = jest.fn().mockResolvedValue(Buffer.from('pdf'));
    const service = new RideService(
      { generatePDF } as unknown as PdfService,
      { findTemplate: () => ruta } as unknown as TemplateService,
      {
        findComprobanteConDetalles: () => ({ id: 'c' }),
        findDetallesByComprobanteId: () => [],
        findTotalesByComprobanteId: () => [],
        findImpuestosByComprobanteId: () => [],
        findPagosByComprobanteId: () => [],
        findInfoAdicionalByComprobanteId: () => [],
        findDetallesAdicionalesByComprobanteId: () => [],
      } as unknown as SriRepositoryService,
      { findLogo: () => undefined } as unknown as EmisoresRepository,
    );
    await service.generarRide('clave');
    expect(generatePDF.mock.calls[0]).toHaveProperty('2', opciones);
  });

  const png = (ancho: number, alto: number) => {
    const buffer = Buffer.alloc(33);
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(buffer);
    buffer.writeUInt32BE(ancho, 16);
    buffer.writeUInt32BE(alto, 20);
    return buffer;
  };
  /** SOI, un segmento APP0 y el SOF2 con las medidas. */
  const jpeg = (ancho: number, alto: number) => {
    const buffer = Buffer.from(
      'ffd8ffe000040000ffc2000b0800000000010100',
      'hex',
    );
    buffer.writeUInt16BE(alto, 13);
    buffer.writeUInt16BE(ancho, 15);
    return buffer;
  };

  it.each([
    ['ancho', png(600, 100), 'image/png', 180, 30],
    ['alto', png(100, 400), 'image/png', 15, 60],
    ['pequeño, sin ampliar', png(40, 20), 'image/png', 40, 20],
    ['JPEG', jpeg(300, 300), 'image/jpeg', 60, 60],
  ])(
    'envía el logo %s como data URI acotado y proporcional',
    async (_n, bytes, tipo, ancho, alto) => {
      const data = await datosCon({ logo: bytes, logo_tipo: tipo });
      expect(data.logo).toEqual({
        src: `data:${tipo};base64,${bytes.toString('base64')}`,
        ancho,
        alto,
      });
    },
  );

  it.each([
    ['sin logo', { logo: null, logo_tipo: null }],
    ['sin emisor', undefined],
    [
      'con un archivo sin medidas legibles',
      { logo: Buffer.from('ffd8ffe0', 'hex'), logo_tipo: 'image/jpeg' },
    ],
  ])('%s los datos quedan como antes', async (_n, logo) => {
    expect(await datosCon(logo)).not.toHaveProperty('logo');
  });
});
