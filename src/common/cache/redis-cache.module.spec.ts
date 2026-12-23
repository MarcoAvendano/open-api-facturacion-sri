import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import type { Cache } from 'cache-manager';
import { RedisCacheModule } from './redis-cache.module';

/** Un Redis en memoria, compartido por todos los clientes. */
const mockRedis = {
  datos: new Map<string, string>(),
  escrituras: [] as unknown[][],
  opciones: [] as object[],
  clientes: [] as { emitir: (evento: string, dato?: unknown) => void }[],
  desconectados: 0,
  caido: false,
};

jest.mock('ioredis', () => ({
  __esModule: true,
  default: class {
    private readonly oyentes = new Map<string, (dato?: unknown) => void>();
    constructor(opciones: object) {
      mockRedis.opciones.push(opciones);
      mockRedis.clientes.push({
        emitir: (evento, dato) => this.oyentes.get(evento)?.(dato),
      });
    }
    on(evento: string, oyente: () => void) {
      this.oyentes.set(evento, oyente);
      return this;
    }
    private responder<T>(accion: () => T): Promise<T> {
      return mockRedis.caido
        ? Promise.reject(new Error('Redis caído'))
        : Promise.resolve(accion());
    }
    get(clave: string) {
      return this.responder(() => mockRedis.datos.get(clave) ?? null);
    }
    set(clave: string, valor: string, ...resto: unknown[]) {
      return this.responder(() => {
        mockRedis.escrituras.push([clave, ...resto]);
        mockRedis.datos.set(clave, valor);
        return 'OK';
      });
    }
    del(clave: string) {
      return this.responder(() => Number(mockRedis.datos.delete(clave)));
    }
    disconnect() {
      mockRedis.desconectados++;
    }
  },
}));

describe('RedisCacheModule', () => {
  const modulos: TestingModule[] = [];
  const instancia = async (): Promise<Cache> => {
    const modulo = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({ redis: { host: 'redis', port: 6380, password: 'x' } }),
          ],
        }),
        RedisCacheModule,
      ],
    }).compile();
    modulos.push(modulo);
    return modulo.get<Cache>(CACHE_MANAGER);
  };

  beforeEach(() => {
    mockRedis.datos.clear();
    mockRedis.escrituras = [];
    mockRedis.opciones = [];
    mockRedis.clientes = [];
    mockRedis.desconectados = 0;
    mockRedis.caido = false;
  });

  afterEach(async () => {
    await Promise.all(modulos.splice(0).map((modulo) => modulo.close()));
    jest.restoreAllMocks();
  });

  it('dos instancias de la app comparten la caché', async () => {
    const [una, otra] = [await instancia(), await instancia()];
    await una.set('clave', { a: 1 }, 5000);
    expect(await otra.get('clave')).toEqual({ a: 1 });
    await otra.del('clave');
    expect(await una.get('clave')).toBeUndefined();
  });

  it('guarda con vencimiento en Redis, por defecto de 5 minutos', async () => {
    const cache = await instancia();
    await cache.set('a', 1, 5000);
    await cache.set('b', 1);
    expect(mockRedis.escrituras).toEqual([
      [expect.stringContaining('a'), 'PX', 5000],
      [expect.stringContaining('b'), 'PX', 300000],
    ]);
  });

  it('usa la base 1 y no deja comandos en espera si Redis no responde', async () => {
    await instancia();
    expect(mockRedis.opciones).toEqual([
      expect.objectContaining({
        host: 'redis',
        port: 6380,
        password: 'x',
        db: 1,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        commandTimeout: 1000,
      }),
    ]);
  });

  it('con Redis caído no falla: lee vacío y no guarda', async () => {
    const cache = await instancia();
    mockRedis.caido = true;
    await expect(cache.get('clave')).resolves.toBeUndefined();
    await expect(cache.set('clave', 1, 5000)).resolves.toBeDefined();
    await expect(cache.del('clave')).resolves.toBeDefined();
    mockRedis.caido = false;
    expect(await cache.get('clave')).toBeUndefined();
  });

  it('avisa la caída una vez, no en cada reconexión', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    await instancia();
    const [cliente] = mockRedis.clientes;
    cliente.emitir('error', new Error('ECONNREFUSED'));
    cliente.emitir('error', new Error('ECONNREFUSED'));
    expect(warn).toHaveBeenCalledTimes(1);
    cliente.emitir('ready');
    cliente.emitir('error', new Error('ECONNREFUSED'));
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('avisa si Redis rechaza comandos, a lo sumo una vez por minuto', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const cache = await instancia();
    mockRedis.caido = true;
    await cache.get('a');
    await cache.set('a', 1);
    expect(warn.mock.calls).toEqual([
      ['Caché Redis no disponible, se sigue sin caché: Redis caído'],
    ]);
    now.mockReturnValue(1_060_000);
    await cache.get('a');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('cierra la conexión al terminar la app', async () => {
    await instancia();
    await modulos.splice(0)[0].close();
    expect(mockRedis.desconectados).toBe(1);
  });
});
