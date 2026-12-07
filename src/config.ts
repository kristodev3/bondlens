import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // There is no authentication, so the server is only reachable from this machine by default.
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  ANTHROPIC_API_KEY: z.string().min(1),
  ANTHROPIC_MODEL: z.string().min(1).default("claude-haiku-5-5"),
  VOYAGE_API_KEY: z.string().min(1),
  VOYAGE_MODEL: z.string().min(1).default("voyage-4-lite"),
  // Account rate limits (dashboard > Rate Limits). Defaults match the free tier
  // without a payment method; raise them after adding one.
  VOYAGE_RPM: z.coerce.number().int().positive().default(3),
  VOYAGE_TPM: z.coerce.number().int().positive().default(10_000),
  // /api/chat stops answering once today's Claude spend (UTC day) reaches this amount.
  DAILY_COST_CAP_USD: z.coerce.number().positive().default(1),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Readonly<Env> {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    // prettifyError reports paths and messages only, never the offending values.
    process.stderr.write(`Invalid environment configuration:\n${z.prettifyError(result.error)}\n`);
    process.exit(1);
  }
  return Object.freeze(result.data);
}

export const env = loadEnv();
