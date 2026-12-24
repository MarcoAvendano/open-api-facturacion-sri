import { sql, type SQL } from 'drizzle-orm';
import { usuarios } from './schema';

/**
 * Compara sin distinguir mayúsculas. PostgreSQL convierte los dos lados:
 * `toLowerCase()` da otro resultado con algunas letras fuera del inglés.
 */
export const sameEmail = (email: string): SQL =>
  sql`lower(${usuarios.email}) = lower(${email})`;
