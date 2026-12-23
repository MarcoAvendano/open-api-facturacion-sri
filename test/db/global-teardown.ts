import { Client } from 'pg';

export default async function globalTeardown() {
  const name = process.env.TEST_DB_NAME;
  if (!name) return;
  const admin = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
}
