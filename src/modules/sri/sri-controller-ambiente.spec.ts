import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EventOwnerService } from '../../common/events/event-owner.service';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import type { EmisoresService } from '../emisores/emisores.service';
import { Ambiente } from './constants';
import type { RideService } from './services/ride.service';
import { SriController } from './sri.controller';
import type { EmisorDeTenantService } from './services/emisor-de-tenant.service';
import type { SriService } from './sri.service';

const jwt: JwtPayload = {
  sub: 'u',
  email: 'u@t.com',
  rol: UserRole.SUPERADMIN,
  tenantId: null,
};
const conKey = (ambiente: Ambiente): JwtPayload => ({
  ...jwt,
  rol: UserRole.USER,
  tenantId: 't',
  apiKey: { id: 'k', ambiente },
});

type Ruta = (
  c: SriController,
  dto: never,
  user: JwtPayload,
) => Promise<unknown>;

const RUTAS: [string, string, Ruta][] = [
  ['factura', 'emitirFactura', (c, d, u) => c.emitirFactura(d, u)],
  [
    'nota de crédito',
    'emitirNotaCredito',
    (c, d, u) => c.emitirNotaCredito(d, u),
  ],
  ['nota de débito', 'emitirNotaDebito', (c, d, u) => c.emitirNotaDebito(d, u)],
  ['retención', 'emitirRetencion', (c, d, u) => c.emitirRetencion(d, u)],
  ['guía', 'emitirGuiaRemision', (c, d, u) => c.emitirGuiaRemision(d, u)],
  ['vista previa', 'generarXmlPreview', (c, d, u) => c.previewFactura(d, u)],
  [
    'factura firmada de depuración',
    'generarFacturaFirmadaDebug',
    (c, d, u) => c.debugFacturaFirmada(d, u),
  ],
];

describe.each(RUTAS)('Ambiente al emitir: %s', (_nombre, metodo, ruta) => {
  const emitir = async (
    delEmisor: string | null,
    pedido?: Ambiente,
    user: JwtPayload = jwt,
  ) => {
    const servicio = jest.fn().mockResolvedValue({});
    const controller = new SriController(
      { [metodo]: servicio } as unknown as SriService,
      {
        validateRucAccess: jest.fn().mockResolvedValue({ ambiente: delEmisor }),
      } as unknown as EmisoresService,
      { get: () => 'test' } as unknown as ConfigService,
      {} as RideService,
      {} as EventOwnerService,
      {} as EmisorDeTenantService,
    );
    const dto = { emisor: { ruc: '1' }, ambiente: pedido };
    const resultado = await ruta(controller, dto as never, user).then(
      () => undefined,
      (error: unknown) => error,
    );
    return { servicio, resultado };
  };
  const recibido = (servicio: jest.Mock) =>
    (servicio.mock.calls[0] as [{ ambiente: string }])[0].ambiente;

  it.each([
    ['1', Ambiente.PRUEBAS],
    ['2', Ambiente.PRODUCCION],
    [null, Ambiente.PRUEBAS],
  ])('sin ambiente y emisor %j usa %s', async (delEmisor, esperado) => {
    const { servicio } = await emitir(delEmisor);
    expect(recibido(servicio)).toBe(esperado);
  });

  it.each([Ambiente.PRUEBAS, Ambiente.PRODUCCION])(
    'respeta el ambiente %s pedido',
    async (pedido) => {
      const otro = pedido === Ambiente.PRUEBAS ? '2' : '1';
      const { servicio } = await emitir(otro, pedido);
      expect(recibido(servicio)).toBe(pedido);
    },
  );

  // La depuración es solo de SUPERADMIN: una API key no llega
  if (metodo !== 'generarFacturaFirmadaDebug') {
    it('con API key usa el ambiente de la key, no el del emisor', async () => {
      const { servicio } = await emitir(
        '1',
        undefined,
        conKey(Ambiente.PRODUCCION),
      );
      expect(recibido(servicio)).toBe(Ambiente.PRODUCCION);
    });

    it('con API key rechaza el otro ambiente', async () => {
      const { servicio, resultado } = await emitir(
        '2',
        Ambiente.PRODUCCION,
        conKey(Ambiente.PRUEBAS),
      );
      expect(resultado).toBeInstanceOf(ForbiddenException);
      expect((resultado as Error).message).toBe(
        'La API key no tiene acceso a este ambiente',
      );
      expect(servicio).not.toHaveBeenCalled();
    });
  }
});
