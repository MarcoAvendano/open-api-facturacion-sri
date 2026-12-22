import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool, QueryResult, QueryResultRow } from 'pg';
import { DatabaseService, type Orm } from '../../src/database';

/** SQL directo para sembrar y comprobar datos, sobre el pool de Drizzle. */
export class TestDatabase extends DatabaseService {
  async query<T extends QueryResultRow = any>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>> {
    return (this.orm as Orm & { $client: Pool }).$client.query<T>(text, params);
  }

  async queryOne<T extends QueryResultRow = any>(
    text: string,
    params?: unknown[],
  ): Promise<T | null> {
    return (await this.query<T>(text, params)).rows[0] || null;
  }
}

/** DatabaseService real conectado a la copia de la base de este archivo. */
export async function connectTestDatabase(
  overrides: Record<string, unknown> = {},
): Promise<TestDatabase> {
  Logger.overrideLogger(false);
  const url = new URL(process.env.TEST_DATABASE_URL!);
  const values: Record<string, unknown> = {
    'database.host': url.hostname,
    'database.port': Number(url.port || 5432),
    'database.name': process.env.TEST_DB_NAME,
    'database.user': decodeURIComponent(url.username),
    'database.password': decodeURIComponent(url.password),
    ...overrides,
  };
  const config = {
    get: (key: string, defaultValue?: unknown) => values[key] ?? defaultValue,
  } as ConfigService;
  const db = new TestDatabase(config);
  await db.onModuleInit();
  return db;
}
