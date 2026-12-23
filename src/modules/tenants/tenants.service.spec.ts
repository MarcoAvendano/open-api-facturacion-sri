import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TenantEstado } from './dto';
import { TenantsRepository } from './tenants.repository';
import { TenantsService } from './tenants.service';

describe('TenantsService: cambios de acceso', () => {
  const repository = { findById: jest.fn(), update: jest.fn() };
  const events = { emit: jest.fn() };
  const service = new TenantsService(
    repository as unknown as TenantsRepository,
    { get: () => false } as unknown as ConfigService,
    events as unknown as EventEmitter2,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    repository.findById.mockResolvedValue({
      id: 't1',
      estado: 'ACTIVO',
      emisores_count: 0,
    });
  });

  it.each([TenantEstado.SUSPENDIDO, TenantEstado.INACTIVO])(
    'avisa al pasar a %s, después de guardar',
    async (estado) => {
      await service.update('t1', { estado });
      expect(events.emit.mock.calls).toEqual([
        ['acceso.cambiado', { tenantId: 't1' }],
      ]);
      expect(repository.update.mock.invocationCallOrder[0]).toBeLessThan(
        events.emit.mock.invocationCallOrder[0],
      );
    },
  );

  it('avisa al inactivar con DELETE', async () => {
    await service.delete('t1');
    expect(events.emit).toHaveBeenCalledWith('acceso.cambiado', {
      tenantId: 't1',
    });
  });

  it('avisa con el id de la base, no con el de la URL en mayúsculas', async () => {
    await service.update('T1', { estado: TenantEstado.SUSPENDIDO });
    await service.delete('T1');
    expect(events.emit.mock.calls).toEqual([
      ['acceso.cambiado', { tenantId: 't1' }],
      ['acceso.cambiado', { tenantId: 't1' }],
    ]);
  });

  it('no avisa si nadie pierde el acceso', async () => {
    await service.update('t1', { nombre: 'Otro' });
    await service.update('t1', { estado: TenantEstado.ACTIVO });
    expect(events.emit).not.toHaveBeenCalled();
  });
});
