import type { ConfigService } from '@nestjs/config';
import { SriSoapClient } from './sri-soap.client';

const CLAVE = `${'0'.repeat(23)}1${'0'.repeat(25)}`;

describe('SriSoapClient — enviarYAutorizar', () => {
  // Un intento de autorización y sin esperas
  const config = {
    get: (key: string, porDefecto: unknown) =>
      key.endsWith('delayMs')
        ? 0
        : key.endsWith('autorizacion.retries')
          ? 1
          : porDefecto,
  } as unknown as ConfigService;
  let client: SriSoapClient;
  let recepcion: jest.SpyInstance;
  let autorizacion: jest.SpyInstance;

  const devuelta = (identificador: string) => ({
    estado: 'DEVUELTA',
    comprobantes: {
      comprobante: {
        claveAcceso: CLAVE,
        mensajes: { mensaje: { identificador, mensaje: 'x', tipo: 'ERROR' } },
      },
    },
  });
  const autorizado = {
    autorizaciones: {
      autorizacion: { estado: 'AUTORIZADO', numeroAutorizacion: CLAVE },
    },
  };

  beforeEach(() => {
    client = new SriSoapClient(config, {} as never);
    recepcion = jest.spyOn(client, 'validarComprobante');
    autorizacion = jest.spyOn(client, 'autorizarComprobante');
  });

  it.each(['43', '70'])(
    'DEVUELTA %s: el SRI ya lo tiene, consulta la autorización',
    async (identificador) => {
      recepcion.mockRejectedValueOnce(new Error('timeout'));
      recepcion.mockResolvedValueOnce(devuelta(identificador));
      autorizacion.mockResolvedValue(autorizado);

      expect(await client.enviarYAutorizar('<x/>', CLAVE)).toMatchObject({
        success: true,
        estado: 'AUTORIZADO',
      });
    },
  );

  it.each(['43', '70'])(
    'DEVUELTA %s sin autorización todavía: queda EN PROCESO, no DEVUELTA',
    async (identificador) => {
      recepcion.mockResolvedValue(devuelta(identificador));
      autorizacion.mockResolvedValue({ numeroComprobantes: '0' });

      expect(await client.enviarYAutorizar('<x/>', CLAVE)).toMatchObject({
        success: false,
        estado: 'EN PROCESO',
      });
    },
  );

  it('DEVUELTA por otro motivo sigue siendo un rechazo', async () => {
    recepcion.mockResolvedValue(devuelta('35'));

    expect(await client.enviarYAutorizar('<x/>', CLAVE)).toMatchObject({
      success: false,
      estado: 'DEVUELTA',
      mensajes: [{ identificador: '35' }],
    });
    expect(autorizacion).not.toHaveBeenCalled();
  });
});
