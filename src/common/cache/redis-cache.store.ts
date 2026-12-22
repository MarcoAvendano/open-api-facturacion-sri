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
  private ultimoAviso = -Infinity;

  constructor(options: RedisOptions) {
    this.client = new Redis({
      ...options,
      // Sin conexión, fallar enseguida en vez de esperar a que vuelva
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      commandTimeout: 1000,
    });
    this.client.on('error', (error: Error) => this.avisar(error));
    this.client.on('ready', () => {
      this.ultimoAviso = -Infinity;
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
      this.avisar(error as Error);
      return undefined;
    }
  }

  /** Falla cada comando y cada reconexión: se avisa una vez por minuto. */
  private avisar(error: Error): void {
    if (Date.now() - this.ultimoAviso < 60_000) return;
    this.ultimoAviso = Date.now();
    this.logger.warn(
      `Caché Redis no disponible, se sigue sin caché: ${error.message}`,
    );
  }
}
