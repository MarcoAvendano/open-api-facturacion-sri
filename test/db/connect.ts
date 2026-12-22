import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../src/database';

/** DatabaseService real conectado a la copia de la base de este archivo. */
export async function connectTestDatabase(
  overrides: Record<string, unknown> = {},
): Promise<DatabaseService> {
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
  const db = new DatabaseService(config);
  await db.onModuleInit();
  return db;
}
