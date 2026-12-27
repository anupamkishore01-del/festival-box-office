import express from "express";
import type pg from "pg";
import type { Plugin } from "vite";
import { createApi } from "./api";

export function localApi(db: pg.Pool): Plugin {
  const app = express();
  app.disable("x-powered-by");
  app.use(createApi(db));
  return {
    name: "local-box-office-api",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (/^\/api(?:[/?]|$)/.test(req.url ?? "")) app(req, res);
        else next();
      });
    },
  };
}
