import { randomUUID } from 'crypto';
import { Client } from 'pg';

/**
 * Cada archivo de test usa su propia copia de la base que crea global-setup,
 * para que ninguno dependa de los datos ni del orden de los demás.
 */
const template = process.env.TEST_DB_NAME;
const name = `${template}_${randomUUID().slice(0, 8)}`;

async function run(statement: string) {
  const admin = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(statement);
  } finally {
    await admin.end();
  }
}

beforeAll(async () => {
  await run(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  process.env.TEST_DB_NAME = name;
});

afterAll(async () => {
  await run(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
});
