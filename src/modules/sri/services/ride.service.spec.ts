import { Test } from '@nestjs/testing';
import { PdfService } from '../../pdf/pdf.service';
import { TemplateService } from '../../template/template.service';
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
});
