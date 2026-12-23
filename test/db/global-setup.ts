import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import globalTeardown from './global-teardown';

/**
 * Crea una base temporal con database/init.sql en el servidor indicado por
 * TEST_DATABASE_URL. Nunca toca bases existentes; el teardown la elimina.
 */
export default async function globalSetup() {
  const serverUrl = process.env.TEST_DATABASE_URL;
  if (!serverUrl) {
    throw new Error(
      'Define TEST_DATABASE_URL con un servidor PostgreSQL de pruebas (ver CONTRIBUTING.md).',
    );
  }

  const name = `sri_test_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: serverUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  process.env.TEST_DB_NAME = name;

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const client = new Client({ connectionString: url.toString() });
  try {
    await client.connect();
    await client.query(
      readFileSync(join(__dirname, '../../database/init.sql'), 'utf8'),
    );
    await client.end();
  } catch (error) {
    // Jest no ejecuta el teardown si el setup falla. Se cierra la conexión
    // antes, porque DROP DATABASE ... FORCE la cortaría y tumbaría el proceso.
    await client.end();
    await globalTeardown();
    throw error;
  }
}
