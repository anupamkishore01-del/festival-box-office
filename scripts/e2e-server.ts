import { createServer } from "vite";
import { setupDatabase } from "../server/db";
import { localApi } from "../server/vite";
import { createTestSchema, testDatabase } from "../tests/database";

await createTestSchema("festival_e2e");
const db = testDatabase("festival_e2e");
await setupDatabase(db);
const vite = await createServer({
  server: { host: "127.0.0.1", port: 5174, strictPort: true },
  plugins: [localApi(db)],
});
await vite.listen();
