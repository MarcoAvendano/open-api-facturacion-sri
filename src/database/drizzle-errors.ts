import { DrizzleQueryError } from 'drizzle-orm/errors';
import { PgPreparedQuery } from 'drizzle-orm/pg-core';

type QueryRunner = {
  queryWithCache: (
    this: unknown,
    sql: string,
    params: unknown[],
    query: () => Promise<unknown>,
  ) => Promise<unknown>;
};

/** Violación del índice único indicado. */
export const esDuplicado = (error: unknown, constraint: string): boolean => {
  const { code, constraint: nombre } = error as {
    code?: string;
    constraint?: string;
  };
  return code === '23505' && nombre === constraint;
};

let installed = false;

/**
 * Drizzle envuelve cada fallo en un DrizzleQueryError cuyo `message` incluye el
 * SQL y los parámetros. El filtro HTTP devuelve `message` al cliente, así que
 * eso expondría datos como los hashes de contraseña. Relanzamos el error
 * original de `pg`, que además conserva `code` (23505, 42P01, ...).
 *
 * Drizzle no ofrece una opción para esto y `queryWithCache` es interno: la
 * versión está fijada en package.json y `pnpm run test:db` cubre este contrato.
 */
export function unwrapDrizzleErrors(): void {
  if (installed) return;
  installed = true;

  const prototype = PgPreparedQuery.prototype as unknown as QueryRunner;
  const original = prototype.queryWithCache;
  prototype.queryWithCache = async function (sql, params, query) {
    try {
      return (await original.call(this, sql, params, query)) as unknown;
    } catch (error) {
      throw error instanceof DrizzleQueryError && error.cause
        ? error.cause
        : error;
    }
  };
}
