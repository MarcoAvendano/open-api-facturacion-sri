import type { ConfigService } from '@nestjs/config';
import * as soap from 'soap';
import { SriSoapClient } from './sri-soap.client';
import { SriSoapFactoryService } from './sri-soap-factory.service';

jest.mock('soap', () => ({ createClientAsync: jest.fn() }));

const CLAVE = `${'0'.repeat(23)}1${'0'.repeat(25)}`;
const nunca = () => new Promise<never>(() => {});

describe('SriSoapClient — tiempos límite', () => {
  const crearCliente = soap.createClientAsync as jest.Mock;
  const valores: Record<string, number> = {};
  const config = {
    get: (key: string, porDefecto?: unknown) => valores[key] ?? porDefecto,
  } as unknown as ConfigService;
  let client: SriSoapClient;

  beforeEach(() => {
    crearCliente.mockReset();
    for (const key of Object.keys(valores)) delete valores[key];
    valores['sri.rateLimiting.recepcion.timeoutMs'] = 30;
    valores['sri.rateLimiting.autorizacion.timeoutMs'] = 40;
    valores['sri.rateLimiting.recepcion.retries'] = 2;
    valores['sri.rateLimiting.recepcion.delayMs'] = 0;
    client = new SriSoapClient(config, new SriSoapFactoryService());
  });

  const llamadas = {
    recepcion: () => client.validarComprobante('<x/>', '1'),
    autorizacion: () => client.autorizarComprobante(CLAVE),
  };

  it.each([
    ['recepcion', 30],
    ['autorizacion', 40],
  ] as const)('%s: limita la carga del WSDL', async (operacion, ms) => {
    crearCliente.mockImplementation(nunca);

    await expect(llamadas[operacion]()).rejects.toThrow(
      `El SRI no respondió en ${ms} ms`,
    );
    expect(crearCliente).toHaveBeenCalledWith(expect.any(String), {
      wsdl_options: { timeout: ms },
    });
  });

  it.each([
    ['recepcion', 'validarComprobanteAsync', 30],
    ['autorizacion', 'autorizacionComprobanteAsync', 40],
  ] as const)('%s: limita la llamada SOAP', async (operacion, metodo, ms) => {
    const llamada = jest.fn(nunca);
    crearCliente.mockResolvedValue({ [metodo]: llamada });

    await expect(llamadas[operacion]()).rejects.toThrow(
      `El SRI no respondió en ${ms} ms`,
    );
    expect(llamada).toHaveBeenCalledWith(expect.any(Object), { timeout: ms });
  });

  it('una recepción sin respuesta se reintenta y termina en error', async () => {
    const llamada = jest.fn(nunca);
    crearCliente.mockResolvedValue({ validarComprobanteAsync: llamada });

    await expect(client.enviarYAutorizar('<x/>', CLAVE)).rejects.toThrow(
      'El SRI no respondió en 30 ms',
    );
    expect(llamada).toHaveBeenCalledTimes(2);
  });

  it.each([NaN, 0, -1])(
    'un valor %s usa el límite por defecto',
    async (valor) => {
      valores['sri.rateLimiting.recepcion.timeoutMs'] = valor;
      const validarComprobanteAsync = jest
        .fn()
        .mockResolvedValue([{ estado: 'RECIBIDA' }]);
      crearCliente.mockResolvedValue({ validarComprobanteAsync });

      await client.validarComprobante('<x/>', '1');

      expect(validarComprobanteAsync).toHaveBeenCalledWith(expect.any(Object), {
        timeout: 30000,
      });
    },
  );
});
