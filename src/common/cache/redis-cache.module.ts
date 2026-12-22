import { Module, Global } from '@nestjs/common';
import { CacheModule } from '@nestjs/cache-manager';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EmisionCacheService } from './emision-cache.service';
import { RedisCacheStore } from './redis-cache.store';

/**
 * Módulo de caché distribuido con Redis.
 * Reemplaza Map in-memory para consistencia multi-nodo.
 * Lee la configuración desde redis.* de la configuración centralizada en vez de variables de entorno directas.
 * TTL configurable via CACHE_TTL_SECONDS (default: 300s = 5min).
 */
@Global()
@Module({
  imports: [
    CacheModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      isGlobal: true,
      useFactory: (configService: ConfigService) => {
        const redisHost = configService.getOrThrow<string>('redis.host');
        const redisPort = configService.getOrThrow<number>('redis.port');
        const redisPassword =
          configService.get<string>('redis.password') || undefined;
        const ttl = configService.get<number>('CACHE_TTL_SECONDS', 300);

        return {
          stores: new RedisCacheStore({
            host: redisHost,
            port: redisPort,
            password: redisPassword,
            db: 1, // DB separada de BullMQ (que usa DB 0)
          }),
          ttl: ttl * 1000, // cache-manager espera ms
        };
      },
    }),
  ],
  providers: [EmisionCacheService],
  exports: [CacheModule, EmisionCacheService],
})
export class RedisCacheModule {}
