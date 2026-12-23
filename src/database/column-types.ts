import { sql, type SQL } from 'drizzle-orm';
import { customType } from 'drizzle-orm/pg-core';

export const bytea = customType<{ data: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * Columna `date` leída como medianoche local, igual que el driver `pg`.
 * El modo `date` de Drizzle usa medianoche UTC, lo que en America/Guayaquil
 * mostraría el día anterior.
 */
export const localDate = customType<{ data: Date; driverData: string }>({
  dataType: () => 'date',
  fromDriver: (value) => {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  },
  toDriver: (value) => {
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${value.getFullYear()}-${month}-${day}`;
  },
});

/**
 * Envía un valor tal como llega y deja que PostgreSQL lo convierta al tipo de
 * la columna. Sirve para fechas en texto (`2026-03-01`) y números hacia
 * `numeric`: así una fecha inexistente falla en vez de correrse de día.
 */
export const pgInput = <Column>(
  value: string | number | Date | null,
): SQL<Column> =>
  // `sql.param` y no el valor suelto: Drizzle expandiría una lista y omitiría
  // `undefined`, y ambos romperían la sentencia
  sql<Column>`${sql.param(value ?? null)}`;

/**
 * Para `.limit()` y `.offset()`. Drizzle omite en silencio un valor negativo y
 * devolvería todas las filas; como parámetro, PostgreSQL lo rechaza.
 */
export const pgRowCount = (value: number): number =>
  // Un valor ausente también debe fallar: LIMIT NULL devuelve todo
  pgInput<number>(value ?? NaN) as unknown as number;
