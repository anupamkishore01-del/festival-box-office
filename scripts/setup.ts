import { pool, setupDatabase } from "../server/db";
try {
  await setupDatabase(pool);
  console.log("Applied migrations and seeded Banyan Auditorium.");
} finally {
  await pool.end();
}
