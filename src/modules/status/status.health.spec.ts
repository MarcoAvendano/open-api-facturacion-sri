import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { HealthCheckError } from '@nestjs/terminus';
import { sql } from 'drizzle-orm';
import { DatabaseHealthIndicator } from './database.health';
import { RedisHealthIndicator } from './redis.health';
import { SriHealthIndicator } from './sri.health';
import { DatabaseService } from '../../database/database.service';

jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    ping: jest.fn().mockResolvedValue('PONG'),
    quit: jest.fn().mockResolvedValue('OK'),
    disconnect: jest.fn(),
  }));
});

describe('Health Indicators', () => {
  describe('DatabaseHealthIndicator', () => {
    let indicator: DatabaseHealthIndicator;
    let db: { orm: { execute: jest.Mock } };

    const crear = async (useValue: unknown) => {
      const module = await Test.createTestingModule({
        providers: [
          DatabaseHealthIndicator,
          { provide: DatabaseService, useValue },
        ],
      }).compile();
      return module.get(DatabaseHealthIndicator);
    };

    beforeEach(async () => {
      db = {
        orm: {
          execute: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
        },
      };
      indicator = await crear(db);
    });

    it('should return healthy status when DB query succeeds', async () => {
      const result = await indicator.isHealthy('database');
      expect(result).toEqual({ database: { status: 'up' } });
      expect(db.orm.execute).toHaveBeenCalledWith(sql`SELECT 1`);
    });

    it('should throw HealthCheckError when DB query fails', async () => {
      db.orm.execute.mockRejectedValue(new Error('Connection refused'));
      const error = await indicator
        .isHealthy('database')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HealthCheckError);
      expect(error).toMatchObject({
        message: 'Database check failed',
        causes: {
          database: { status: 'down', message: 'Connection refused' },
        },
      });
    });

    it('responde down con el mensaje del 503 si no hay pool', async () => {
      // Sin onModuleInit no hay pool
      const sinPool = await crear(new DatabaseService({} as ConfigService));
      await expect(sinPool.isHealthy('database')).rejects.toMatchObject({
        causes: {
          database: {
            status: 'down',
            message:
              'La base de datos no está disponible. El pool de conexiones no fue inicializado correctamente. Verifica la variable DATABASE_URL y que PostgreSQL esté corriendo.',
          },
        },
      });
    });
  });

  describe('RedisHealthIndicator', () => {
    let indicator: RedisHealthIndicator;
    let configService: { getOrThrow: jest.Mock; get: jest.Mock };

    beforeEach(async () => {
      configService = {
        getOrThrow: jest.fn((key: string) => {
          if (key === 'redis.host') return 'localhost';
          if (key === 'redis.port') return 6379;
          if (key === 'redis.db') return 0;
          return undefined;
        }),
        get: jest.fn(() => undefined),
      };

      const module = await Test.createTestingModule({
        providers: [
          RedisHealthIndicator,
          { provide: ConfigService, useValue: configService },
        ],
      }).compile();

      indicator = module.get(RedisHealthIndicator);
    });

    it('should return healthy status when Redis ping succeeds', async () => {
      const result = await indicator.isHealthy('redis');
      expect(result['redis'].status).toBe('up');
    });

    it('should throw HealthCheckError when Redis connection fails', async () => {
      const Redis = require('ioredis');
      Redis.mockImplementationOnce(() => ({
        connect: jest.fn().mockRejectedValue(new Error('Connection refused')),
        quit: jest.fn().mockResolvedValue('OK'),
        disconnect: jest.fn(),
      }));

      await expect(indicator.isHealthy('redis')).rejects.toThrow(
        HealthCheckError,
      );
    });
  });

  describe('SriHealthIndicator', () => {
    let indicator: SriHealthIndicator;
    let configService: { getOrThrow: jest.Mock };

    beforeEach(async () => {
      configService = {
        getOrThrow: jest.fn(
          () =>
            'https://celcer.sri.gob.ec/ComprobantesElectronicos/ws/recepcionComprobantesOffline?wsdl',
        ),
      };

      const module = await Test.createTestingModule({
        providers: [
          SriHealthIndicator,
          { provide: ConfigService, useValue: configService },
        ],
      }).compile();

      indicator = module.get(SriHealthIndicator);
    });

    it('should return healthy status when SRI is reachable (200)', async () => {
      global.fetch = jest.fn().mockResolvedValue({ status: 200 }) as any;

      const result = await indicator.isHealthy('sri');
      expect(result['sri'].status).toBe('up');
    });

    it('should return healthy status when SRI returns 405 (Method Not Allowed)', async () => {
      global.fetch = jest.fn().mockResolvedValue({ status: 405 }) as any;

      const result = await indicator.isHealthy('sri');
      expect(result['sri'].status).toBe('up');
    });

    it('should throw HealthCheckError when SRI returns 500', async () => {
      global.fetch = jest.fn().mockResolvedValue({ status: 500 }) as any;

      await expect(indicator.isHealthy('sri')).rejects.toThrow(
        HealthCheckError,
      );
    });

    it('should throw HealthCheckError when fetch fails', async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new Error('Network error')) as any;

      await expect(indicator.isHealthy('sri')).rejects.toThrow(
        HealthCheckError,
      );
    });
  });
});
