export interface CloudApiConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  otpTtlSeconds: number;
  otpRateLimitSeconds: number;
  publicApiUrl: string;
  publicWebUrl: string;
  corsOrigins: string[];
  githubClientId: string;
  githubClientSecret: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpFrom: string;
}

export function loadCloudApiConfig(
  env: Record<string, string | undefined> = process.env,
): CloudApiConfig {
  const portRaw = Number(env['PORT'] ?? '8787');
  const smtpPortRaw = Number(env['SMTP_PORT'] ?? '587');
  const corsRaw =
    env['CORS_ORIGINS'] ??
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173,http://tauri.localhost,https://tauri.localhost';

  return {
    port: Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 8787,
    databaseUrl: env['DATABASE_URL']?.trim() ?? '',
    redisUrl: env['REDIS_URL']?.trim() ?? '',
    jwtSecret: env['JWT_SECRET']?.trim() || 'archweft-dev-insecure-jwt-secret-change-me',
    accessTokenTtlSeconds: 15 * 60, // 15 minutes
    refreshTokenTtlSeconds: 30 * 24 * 60 * 60, // 30 days
    otpTtlSeconds: 10 * 60, // 10 minutes
    otpRateLimitSeconds: 60,
    publicApiUrl: (env['PUBLIC_API_URL']?.trim() || 'http://localhost:8787').replace(/\/+$/, ''),
    publicWebUrl: (env['PUBLIC_WEB_URL']?.trim() || 'http://localhost:5173').replace(/\/+$/, ''),
    corsOrigins: corsRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== ''),
    githubClientId: env['GITHUB_CLIENT_ID']?.trim() ?? '',
    githubClientSecret: env['GITHUB_CLIENT_SECRET']?.trim() ?? '',
    smtpHost: env['SMTP_HOST']?.trim() ?? '',
    smtpPort: Number.isFinite(smtpPortRaw) && smtpPortRaw > 0 ? smtpPortRaw : 587,
    smtpUser: env['SMTP_USER']?.trim() ?? '',
    smtpPass: env['SMTP_PASS']?.trim() ?? '',
    smtpFrom: env['SMTP_FROM']?.trim() || 'ArchWeft <noreply@archweft.dev>',
  };
}
