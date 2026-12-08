import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_TTL_SECONDS: z.coerce.number().int().positive().default(2592000),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  WHATSAPP_GATEWAY_MODE: z.enum(['placeholder', 'external']).default('placeholder'),
  WHATSAPP_API_BASE_URL: z.string().optional(),
  WHATSAPP_API_SECRET: z.string().optional(),
}).transform((raw) => ({
  ...raw,
  COOKIE_SECURE: raw.COOKIE_SECURE === undefined ? raw.NODE_ENV === 'production' : raw.COOKIE_SECURE === 'true',
}));

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    const parsed = envSchema.parse(process.env);
    if (parsed.NODE_ENV === 'production') {
      const placeholderSecrets = new Set([
        'replace-with-32-plus-char-random-secret',
        'replace-with-different-32-plus-char-random-secret',
      ]);
      if (placeholderSecrets.has(parsed.JWT_ACCESS_SECRET) || placeholderSecrets.has(parsed.JWT_REFRESH_SECRET)) {
        throw new Error('Production startup rejected: replace placeholder JWT secrets before running in production');
      }
    }
    cachedEnv = parsed;
  }
  return cachedEnv;
}
