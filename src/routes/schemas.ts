import { z } from "zod";

export const ErrorResponse = z.object({
  error: z.string(),
  message: z.string(),
});

export const IdParams = z.object({
  id: z.uuid(),
});
