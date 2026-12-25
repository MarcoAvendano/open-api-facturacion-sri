import { UnprocessableEntityException } from '@nestjs/common';
import type { EmisoresRepository } from '../../emisores/emisores.repository';
import type { PuntosEmisionRepository } from '../../puntos-emision/puntos-emision.repository';
import { EmisorDeTenantService } from './emisor-de-tenant.service';

describe('EmisorDeTenantService', () => {
  const emisor = {
    id: 'emisor-1',
    ruc: '0924383631001',
    razon_social: 'Mi Empresa',
    nombre_comercial: null,
    direccion_matriz: 'Matriz',
    obligado_contabilidad: false,
    contribuyente_especial: null,
    agente_retencion: null,
    contribuyente_rimpe: false,
  };
  const punto = {
    establecimiento: '002',
    punto_emision: '003',
    direccion: 'Sucursal',
  };
  const emisores = { findActivosByTenant: jest.fn() };
  const puntos = { findActivosByEmisor: jest.fn() };
  const service = new EmisorDeTenantService(
    emisores as unknown as EmisoresRepository,
    puntos as unknown as PuntosEmisionRepository,
  );

  beforeEach(() => {
    emisores.findActivosByTenant.mockReset().mockResolvedValue([emisor]);
    puntos.findActivosByEmisor.mockReset().mockResolvedValue([punto]);
  });

  it('busca solo en el tenant indicado y completa el bloque', async () => {
    await expect(service.completar('tenant-1')).resolves.toEqual({
      ruc: '0924383631001',
      razonSocial: 'Mi Empresa',
      dirMatriz: 'Matriz',
      dirEstablecimiento: 'Sucursal',
      establecimiento: '002',
      puntoEmision: '003',
      obligadoContabilidad: 'NO',
    });
    expect(emisores.findActivosByTenant).toHaveBeenCalledWith('tenant-1');
    expect(puntos.findActivosByEmisor).toHaveBeenCalledWith('emisor-1');
  });

  it.each([undefined, null, ''])(
    'sin tenant (%j) no consulta ningún emisor',
    async (tenantId) => {
      await expect(service.completar(tenantId)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(emisores.findActivosByTenant).not.toHaveBeenCalled();
    },
  );

  it('con varios emisores activos pide enviar emisor', async () => {
    emisores.findActivosByTenant.mockResolvedValue([emisor, emisor]);
    await expect(service.completar('tenant-1')).rejects.toThrow(
      'Hay varios emisores activos: envíe `emisor`',
    );
    expect(puntos.findActivosByEmisor).not.toHaveBeenCalled();
  });
});
