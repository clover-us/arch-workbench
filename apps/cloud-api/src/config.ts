import { generateRsaKeyPairPem, sha256Hex } from './crypto';

export interface CloudApiConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtAlg: 'HS256' | 'RS256';
  jwtSecret: string;
  jwtPrivateKeyPem: string;
  jwtPublicKeyPem: string;
  jwtKeyId: string;
  /** 自有同步资源节点配置：指向官方 /.well-known/jwks.json 公钥端点（无需共享私密 JWT_SECRET） */
  authJwksUrl: string;
  /** 可选自有同步资源节点额外访问令牌（客户端通过 X-ArchWeft-Sync-Token 传递） */
  syncResourceToken: string;
  /** 可选静态前端目录（用于同源托管只读分享 Web Viewer） */
  webDistDir: string;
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

function unescapePem(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/\\n/g, '\n');
}

export function loadCloudApiConfig(
  env: Record<string, string | undefined> = process.env,
): CloudApiConfig {
  const portRaw = Number(env['PORT'] ?? '8787');
  const smtpPortRaw = Number(env['SMTP_PORT'] ?? '587');
  const corsRaw =
    env['CORS_ORIGINS'] ??
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173,http://tauri.localhost,https://tauri.localhost,tauri://localhost,https://archweft.com,https://cloud.archweft.com';

  let jwtPrivateKeyPem = unescapePem(env['JWT_PRIVATE_KEY_PEM']);
  let jwtPublicKeyPem = unescapePem(env['JWT_PUBLIC_KEY_PEM']);
  const requestedAlg = (env['JWT_ALG'] ?? '').trim().toUpperCase();
  const jwtAlg: 'HS256' | 'RS256' =
    requestedAlg === 'RS256' || jwtPrivateKeyPem !== '' ? 'RS256' : 'HS256';

  let jwtKeyId = env['JWT_KEY_ID']?.trim() ?? '';
  if (jwtAlg === 'RS256' && (jwtPrivateKeyPem === '' || jwtPublicKeyPem === '')) {
    const generated = generateRsaKeyPairPem();
    jwtPrivateKeyPem = generated.privateKeyPem;
    jwtPublicKeyPem = generated.publicKeyPem;
    if (jwtKeyId === '') jwtKeyId = generated.keyId;
  } else if (jwtPublicKeyPem !== '' && jwtKeyId === '') {
    jwtKeyId = `aw_${sha256Hex(jwtPublicKeyPem).slice(0, 12)}`;
  } else if (jwtKeyId === '') {
    jwtKeyId = 'hs256_default';
  }

  return {
    port: Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 8787,
    databaseUrl: env['DATABASE_URL']?.trim() ?? '',
    redisUrl: env['REDIS_URL']?.trim() ?? '',
    jwtAlg,
    jwtSecret: env['JWT_SECRET']?.trim() || 'archweft-dev-insecure-jwt-secret-change-me',
    jwtPrivateKeyPem,
    jwtPublicKeyPem,
    jwtKeyId,
    authJwksUrl: env['AUTH_JWKS_URL']?.trim() ?? '',
    syncResourceToken: env['SYNC_RESOURCE_TOKEN']?.trim() ?? '',
    webDistDir: env['WEB_DIST_DIR']?.trim() ?? '',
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
    smtpFrom: env['SMTP_FROM']?.trim() || 'ArchWeft <noreply@archweft.com>',
  };
}
