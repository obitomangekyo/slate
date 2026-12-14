import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const env = createEnv({
  server: {
    PORT: z.coerce.number().int().positive().min(1_024).max(65_535).default(3_001),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),

    MONGODB_URI: z.url(),
    REDIS_URL: z.url(),

    // Accept a comma-separated list so one setting can allow local and deployed sites.
    CORS_ORIGINS: z
      .string()
      .default("http://localhost:3000")
      .transform((val) => val.split(",").map((origin) => origin.trim()))
      .pipe(z.array(z.url())),

    WEB_APP_URL: z.url().default("http://localhost:3000"),

    // Require long signing keys so guessing them is impractical.
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_REFRESH_SECRET: z.string().min(32),
    EMAIL_VERIFICATION_SECRET: z.string().min(32),

    GOOGLE_CLIENT_ID: z.string(),
    GOOGLE_CLIENT_SECRET: z.string(),
    GOOGLE_REDIRECT_URI: z.url().default("http://localhost:3000/api/auth/google/callback"),

    MAIL_TRANSPORT: z.enum(["gmail", "smtp"]).default("gmail"),
    GMAIL_USER: z.string().optional(),
    GMAIL_APP_PASSWORD: z.string().optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_FROM: z.string().optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});

export const mailConfig = z
  .discriminatedUnion("MAIL_TRANSPORT", [
    z.object({
      MAIL_TRANSPORT: z.literal("gmail"),
      GMAIL_USER: z.email(),
      GMAIL_APP_PASSWORD: z.string().min(1),
    }),
    z.object({
      MAIL_TRANSPORT: z.literal("smtp"),
      SMTP_HOST: z.string().min(1),
      SMTP_PORT: z.number().int().min(1).max(65_535),
      SMTP_SECURE: z.boolean(),
      SMTP_FROM: z.email(),
      SMTP_USER: z.string().min(1),
      SMTP_PASSWORD: z.string().min(1),
    }),
  ])
  .parse({
    MAIL_TRANSPORT: env.MAIL_TRANSPORT,
    GMAIL_USER: env.GMAIL_USER,
    GMAIL_APP_PASSWORD: env.GMAIL_APP_PASSWORD,
    SMTP_HOST: env.SMTP_HOST,
    SMTP_PORT: env.SMTP_PORT,
    SMTP_SECURE: env.SMTP_SECURE,
    SMTP_FROM: env.SMTP_FROM,
    SMTP_USER: env.SMTP_USER,
    SMTP_PASSWORD: env.SMTP_PASSWORD,
  });
