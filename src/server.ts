import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { env } from "./config.js";
import { pool } from "./db.js";
import rateLimit from "@fastify/rate-limit";
import { chatRoutes } from "./routes/chat.js";
import { documentRoutes } from "./routes/documents.js";
import { healthRoutes } from "./routes/health.js";
import { metricsRoutes } from "./routes/metrics.js";
import { failInterruptedIngestions } from "./services/ingestion.js";

const app = Fastify({
  logger: {
    level: env.NODE_ENV === "production" ? "info" : "debug",
    redact: ["req.headers.authorization"],
  },
}).withTypeProvider<ZodTypeProvider>();

// Zod schemas drive request validation, response serialization, and the OpenAPI spec.
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

await app.register(swagger, {
  openapi: {
    info: {
      title: "BondLens API",
      description: "AI research assistant for Indonesian bond prospectuses",
      version: "0.1.0",
    },
  },
  transform: jsonSchemaTransform,
});
await app.register(swaggerUi, { routePrefix: "/docs" });

// Limits are opt-in per route (see each route's config.rateLimit).
await app.register(rateLimit, { global: false });

await app.register(healthRoutes);
await app.register(documentRoutes);
await app.register(chatRoutes);
await app.register(metricsRoutes);

// The Vue UI, once built (npm run build). In development Vite serves it with an /api proxy.
const webDist = fileURLToPath(new URL("../web/dist/", import.meta.url));
if (existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist });
} else {
  app.log.info("web/dist not found; run `npm run build` to serve the UI from this server");
}

app.addHook("onClose", async () => {
  await pool.end();
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  app.log.info({ signal }, "shutting down");
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, "error during shutdown");
    process.exit(1);
  }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

try {
  const interrupted = await failInterruptedIngestions();
  if (interrupted > 0) app.log.warn({ count: interrupted }, "marked interrupted ingestions as failed");
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error({ err }, "failed to start server");
  await pool.end().catch(() => {});
  process.exit(1);
}
