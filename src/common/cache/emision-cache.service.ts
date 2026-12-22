import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import type { Cache } from 'cache-manager';

export const claveEmisor = (ruc: string) => `emisor:ruc:${ruc}`;

export const clavePuntoEmision = (
  emisorId: string,
  establecimiento: string,
  puntoEmision: string,
) => `punto-emision:${emisorId}:${establecimiento}:${puntoEmision}`;

/**
 * Olvida lo que la emisión tiene en caché. Lo llama todo repository que cambie
 * un emisor o un punto de emisión, después de escribir. Si Redis no responde,
 * el dato viejo dura hasta que venza.
 */
@Injectable()
export class EmisionCacheService {
  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  async olvidarEmisores(rucs: string[]): Promise<void> {
    await Promise.all(
      [...new Set(rucs)].map((ruc) => this.cache.del(claveEmisor(ruc))),
    );
  }

  async olvidarPuntoEmision(
    emisorId: string,
    establecimiento: string,
    puntoEmision: string,
  ): Promise<void> {
    await this.cache.del(
      clavePuntoEmision(emisorId, establecimiento, puntoEmision),
    );
  }
}
