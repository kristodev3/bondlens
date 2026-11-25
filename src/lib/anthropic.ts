import Anthropic from "@anthropic-ai/sdk";
import { env } from "../config.js";

export const anthropic = new Anthropic({
  apiKey: env.ANTHROPIC_API_KEY,
  timeout: 60_000,
  maxRetries: 2,
});
