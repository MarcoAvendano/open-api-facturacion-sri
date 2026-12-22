import { Logger } from '@nestjs/common';
import Redis, { type RedisOptions } from 'ioredis';

/**
 * Almacén de la caché en Redis, con la interfaz que usa cache-manager 7 (Keyv).
 *
 * La caché es opcional: si Redis no responde, leer devuelve vacío y escribir no
 * hace nada, para que la app siga con PostgreSQL.
 */
export class RedisCacheStore {
  private readonly logger = new Logger(RedisCacheStore.name);
  private readonly client: Redis;
  private caido = false;

  constructor(options: RedisOptions) {
    this.client = new Redis({
      ...options,
      // Sin conexión, fallar enseguida en vez de esperar a que vuelva
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      commandTimeout: 1000,
    });
    // ioredis emite un error por cada reconexión: se avisa uno por caída
    this.client.on('error', (error: Error) => {
      if (this.caido) return;
      this.caido = true;
      this.logger.warn(
        `Caché Redis no disponible, se sigue sin caché: ${error.message}`,
      );
    });
    this.client.on('ready', () => {
      this.caido = false;
    });
  }

  async get(key: string): Promise<string | undefined> {
    const value = await this.intentar(() => this.client.get(key));
    return value ?? undefined;
  }

  async set(key: string, value: string, ttlMs?: number): Promise<boolean> {
    const saved = await this.intentar(() =>
      ttlMs
        ? this.client.set(key, value, 'PX', ttlMs)
        : this.client.set(key, value),
    );
    return saved === 'OK';
  }

  async delete(key: string): Promise<boolean> {
    return (await this.intentar(() => this.client.del(key))) === 1;
  }

  /** Vacía la base de Redis, que es solo de la caché. */
  async clear(): Promise<void> {
    await this.intentar(() => this.client.flushdb());
  }

  disconnect(): Promise<void> {
    this.client.disconnect();
    return Promise.resolve();
  }

  private async intentar<T>(accion: () => Promise<T>): Promise<T | undefined> {
    try {
      return await accion();
    } catch (error) {
      this.logger.debug(`Caché omitida: ${(error as Error).message}`);
      return undefined;
    }
  }
}
