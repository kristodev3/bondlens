import { z } from "zod";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { pool } from "../db.js";

const HealthOk = z.object({
  status: z.literal("ok"),
  db: z.literal("ok"),
});

const HealthError = z.object({
  status: z.literal("error"),
  db: z.literal("unreachable"),
});

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/health",
    {
      schema: {
        tags: ["system"],
        summary: "Liveness and database connectivity check",
        response: { 200: HealthOk, 503: HealthError },
      },
    },
    async (request, reply) => {
      try {
        await pool.query("SELECT 1");
        return { status: "ok", db: "ok" } as const;
      } catch (err) {
        request.log.error({ err }, "health check: database unreachable");
        return reply.code(503).send({ status: "error", db: "unreachable" });
      }
    },
  );
};
