import 'dotenv/config';
import { closePool, initDb } from '../src/db.js';

try {
  await initDb();
  console.log('Database initialization completed.');
} catch (error) {
  console.error('Database initialization failed:', error);
  process.exitCode = 1;
} finally {
  await closePool();
}
