import { Pool, PoolClient, QueryResult } from 'pg';
import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { unwrapDrizzleErrors } from './drizzle-errors';
import * as schema from './schema';

export type Orm = NodePgDatabase<typeof schema>;

/**
 * Drizzle dentro de una transacción abierta. Sin `transaction`: abrir otra
 * sobre la misma conexión confirmaría la exterior antes de tiempo.
 */
export type OrmTx = Omit<Orm, 'transaction'>;

type RunQuery = (
  query: string | { text: string },
  params?: unknown[],
) => Promise<QueryResult>;

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private pool: Pool | undefined;
  private drizzleDb: Orm | undefined;
  private readonly logger = new Logger(DatabaseService.name);

  constructor(private configService: ConfigService) {}

  async onModuleInit() {
    try {
      this.pool = new Pool({
        host: this.configService.get<string>('database.host'),
        port: this.configService.get<number>('database.port'),
        database: this.configService.get<string>('database.name'),
        user: this.configService.get<string>('database.user'),
        password: this.configService.get<string>('database.password'),
        ssl:
          this.configService.get('database.ssl') === 'true'
            ? { rejectUnauthorized: false }
            : undefined,
        // Pool configurable desde .env
        max: this.configService.get<number>('DB_POOL_MAX', 10),
        idleTimeoutMillis: this.configService.get<number>(
          'DB_POOL_IDLE_TIMEOUT',
          30000,
        ),
        connectionTimeoutMillis: this.configService.get<number>(
          'DB_CONNECTION_TIMEOUT',
          10000,
        ),
        application_name: `open-api-facturacion-sri-${process.env.NODE_ENV ?? 'dev'}`,
      });

      // Listener de errores del pool
      this.pool.on('error', (err) => {
        this.logger.error(
          `Error inesperado en cliente idle del pool: ${err.message}`,
        );
      });

      this.pool.query = this.timed(
        this.pool.query.bind(this.pool) as unknown as RunQuery,
      ) as unknown as Pool['query'];
      unwrapDrizzleErrors();
      this.drizzleDb = drizzle(this.pool, { schema });

      // Test connection
      const client = await this.pool.connect();
      this.logger.log(
        '✅ Conexión a la base de datos establecida correctamente',
      );
      client.release();
    } catch (error) {
      // No relanzar — dejar que la app arranque pero con errores claros en cada query
      this.logger.error(
        '❌ No se pudo conectar a la base de datos al arrancar',
        error,
      );
      this.pool = undefined;
      this.drizzleDb = undefined;
    }
  }

  async onModuleDestroy() {
    if (this.pool) {
      await this.pool.end();
      this.logger.log('Database connection pool closed');
    }
  }

  /**
   * Acceso tipado con Drizzle, sobre el pool de conexiones.
   * Solo deben usarlo los repositories.
   */
  get orm(): Orm {
    if (!this.drizzleDb) {
      throw this.unavailable();
    }
    return this.drizzleDb;
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException(
      'La base de datos no está disponible. El pool de conexiones no fue inicializado correctamente. Verifica la variable DATABASE_URL y que PostgreSQL esté corriendo.',
    );
  }

  /**
   * Mide y registra cada consulta, dentro o fuera de una transacción.
   * Solo loguea operación y latencia — nunca el SQL crudo ni los valores.
   */
  private timed(run: RunQuery): RunQuery {
    return async (query, params) => {
      const text = typeof query === 'string' ? query : query.text;
      const operation = text.trim().split(/\s+/)[0].toUpperCase();
      const slowQueryThreshold = this.configService.get<number>(
        'DB_SLOW_QUERY_THRESHOLD_MS',
        1000,
      );
      const start = Date.now();

      try {
        const result = await run(query, params);
        const duration = Date.now() - start;
        if (duration > slowQueryThreshold) {
          this.logger.warn(`[DB] ⚠️ Query lento: ${operation} → ${duration}ms`);
        } else {
          this.logger.debug(`[DB] ${operation} → ${duration}ms`);
        }
        return result;
      } catch (error) {
        const duration = Date.now() - start;
        this.logger.error(
          `[DB] ❌ ${operation} falló en ${duration}ms: ${(error as Error).message}`,
        );
        throw error;
      }
    };
  }

  /**
   * Execute a transaction with automatic commit/rollback.
   *
   * `tx` es Drizzle sobre la conexión de la transacción. No se usa
   * `orm.transaction()` porque en Drizzle 0.45 un BEGIN fallido no devuelve la
   * conexión al pool.
   */
  async transaction<T>(callback: (tx: OrmTx) => Promise<T>): Promise<T> {
    if (!this.pool) {
      throw new ServiceUnavailableException(
        'La base de datos no está disponible.',
      );
    }
    const client = await this.pool.connect();
    let broken: Error | undefined;
    // El pool solo escucha a las conexiones libres: si esta se corta y nadie
    // atiende su `error`, Node termina el proceso
    const onError = (error: Error) => {
      broken = error;
      this.logger.error(`[DB] ❌ Conexión perdida: ${error.message}`);
    };
    client.on('error', onError);
    const tx = drizzle(
      {
        query: this.timed(client.query.bind(client) as unknown as RunQuery),
      } as unknown as PoolClient,
      { schema },
    );

    try {
      await client.query('BEGIN');
      const result = await callback(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        // El error que importa es el original
        broken = rollbackError as Error;
        this.logger.error(
          `[DB] ❌ ROLLBACK falló: ${(rollbackError as Error).message}`,
        );
      }
      throw error;
    } finally {
      client.removeListener('error', onError);
      // Con un error, el pool descarta la conexión en vez de reutilizarla
      client.release(broken);
    }
  }
}
