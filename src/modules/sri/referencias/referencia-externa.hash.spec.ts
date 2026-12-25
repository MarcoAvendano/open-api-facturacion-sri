import type { TipoComprobante } from '../constants';
import type { SriBaseService } from '../services/sri-base.service';
import type { SriRepositoryService } from '../services/sri-repository.service';
import type { XmlStorageService } from '../services/xml-storage.service';
import { ReferenciaExternaService } from './referencia-externa.service';
import type { ReferenciasRepository } from './referencias.repository';

describe('ReferenciaExternaService — hash del pedido', () => {
  const insertar = jest.fn().mockResolvedValue('reserva-1');
  const service = new ReferenciaExternaService(
    { insertar } as unknown as ReferenciasRepository,
    {
      findEmisorByRuc: jest.fn().mockResolvedValue({ id: 'emisor-1' }),
    } as unknown as SriRepositoryService,
    {} as XmlStorageService,
    {} as SriBaseService,
  );
  const cuerpo = { fechaEmision: '07/02/2026', referenciaExterna: 'ORDEN-1' };
  const emisor = { ruc: '0924383631001', razonSocial: 'E' };
  const hash = async (
    pedido: { emisor: typeof emisor },
    emisorCompletado?: boolean,
  ) => {
    const { reserva } = await service.reservar(
      '01' as TipoComprobante,
      { ...cuerpo, ambiente: '1' as never, ...pedido },
      false,
      emisorCompletado,
    );
    return reserva!.hash;
  };

  // sha256 de {"ambiente":"1","fechaEmision":"07/02/2026"}
  const SIN_EMISOR =
    'a9b8f1f7558b10b41537f5bb9b8c08634ebdaae8520e015d6fba8eb842aab5cb';

  // Valor calculado con la versión anterior: los guardados siguen valiendo
  it('con emisor explícito es el de siempre', async () => {
    await expect(hash({ emisor })).resolves.toBe(
      '75771d52bc34632c41a43d734539e9f36a2692bea328860ff2c968c634db6465',
    );
  });

  it('con emisor completado es el del cuerpo sin él', async () => {
    await expect(hash({ emisor }, true)).resolves.toBe(SIN_EMISOR);
    await expect(
      hash({ emisor: { ...emisor, razonSocial: 'Otra' } }, true),
    ).resolves.toBe(SIN_EMISOR);
  });
});
