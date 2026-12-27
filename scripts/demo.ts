import { createServer } from "vite";
import { pool, setupDatabase } from "../server/db";
import { localApi } from "../server/vite";

await setupDatabase(pool);
const vite = await createServer({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT ?? 5173),
    strictPort: true,
  },
  plugins: [localApi(pool)],
});
await vite.listen();
vite.printUrls();
