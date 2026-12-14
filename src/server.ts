import Fastify from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import { registerV1Routes } from "./routes/v1.js";

export async function buildApp() {
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
    trustProxy: true,
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  await app.register(cors, {
    origin: process.env.FRONTEND_ORIGIN || "http://localhost:3000",
    credentials: true,
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024 } });
  await registerV1Routes(app);

  return app;
}

const isMainModule =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("server.ts") || process.argv[1].endsWith("server.js"));

if (isMainModule) {
  const port = Number(process.env.PORT ?? "4000");
  const host = process.env.HOST ?? "0.0.0.0";

  buildApp()
    .then((app) => app.listen({ port, host }))
    .then(() => {
      console.log(`Gharsetu backend listening on http://${host}:${port}`);
    })
    .catch((err) => {
      console.error("Failed to start Gharsetu backend:", err);
      process.exit(1);
    });
}

