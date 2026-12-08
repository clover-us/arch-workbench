import crypto from 'node:crypto';

export function randomUuid(): string {
  return crypto.randomUUID();
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function sha256Base64Url(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('base64url');
}

export function randomUrlToken(byteLen = 32): string {
  return crypto.randomBytes(byteLen).toString('base64url');
}

export function randomShareSlug(): string {
  // 12 random bytes -> 16 URL-safe chars (~96 bits entropy)
  return crypto.randomBytes(12).toString('base64url');
}

export function generateNumericOtp(digits = 6): string {
  const max = 10 ** digits;
  const num = crypto.randomInt(0, max);
  return String(num).padStart(digits, '0');
}

/**
 * 使用 Node 原生 scrypt + 随机 16 字节盐做密码哈希（零 C++ 原生编译依赖）。
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export interface AccessTokenClaims {
  sub: string;
  email: string;
  iat: number;
  exp: number;
}

export interface JwksKeyEntry {
  kty: 'RSA';
  use: 'sig';
  alg: 'RS256';
  kid: string;
  n: string;
  e: string;
}

export interface JwksDocument {
  keys: JwksKeyEntry[];
}

export interface JwtSigningConfig {
  alg: 'HS256' | 'RS256';
  secret: string;
  privateKeyPem?: string;
  publicKeyPem?: string;
  keyId: string;
}

export function generateRsaKeyPairPem(): { privateKeyPem: string; publicKeyPem: string; keyId: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const keyId = `aw_${sha256Hex(publicKey).slice(0, 12)}`;
  return { privateKeyPem: privateKey, publicKeyPem: publicKey, keyId };
}

export function buildJwksDocument(publicKeyPem: string, kid: string): JwksDocument {
  const keyObj = crypto.createPublicKey(publicKeyPem);
  const jwk = keyObj.export({ format: 'jwk' }) as { kty?: string; n?: string; e?: string };
  if (jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') {
    return { keys: [] };
  }
  return {
    keys: [
      {
        kty: 'RSA',
        use: 'sig',
        alg: 'RS256',
        kid,
        n: jwk.n,
        e: jwk.e,
      },
    ],
  };
}

function parseClaimsPayload(bodyB64: string): AccessTokenClaims | null {
  try {
    const parsed = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as Partial<AccessTokenClaims>;
    if (
      typeof parsed.sub !== 'string' ||
      typeof parsed.email !== 'string' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.iat !== 'number'
    ) {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) return null;
    return parsed as AccessTokenClaims;
  } catch {
    return null;
  }
}

export function decodeJwtHeader(token: string): { alg?: string; kid?: string; typ?: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0]) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as { alg?: string; kid?: string; typ?: string };
    }
    return null;
  } catch {
    return null;
  }
}

export function signAccessToken(
  payload: { sub: string; email: string },
  secret: string,
  ttlSeconds: number,
): string {
  return signAccessTokenWithConfig(
    payload,
    { alg: 'HS256', secret, keyId: 'hs256_default' },
    ttlSeconds,
  );
}

export function signAccessTokenWithConfig(
  payload: { sub: string; email: string },
  signing: JwtSigningConfig,
  ttlSeconds: number,
): string {
  const now = Math.floor(Date.now() / 1000);
  const claims: AccessTokenClaims = {
    sub: payload.sub,
    email: payload.email,
    iat: now,
    exp: now + ttlSeconds,
  };
  const bodyB64 = Buffer.from(JSON.stringify(claims)).toString('base64url');

  if (signing.alg === 'RS256' && signing.privateKeyPem) {
    const headerB64 = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: signing.keyId }),
    ).toString('base64url');
    const signingInput = `${headerB64}.${bodyB64}`;
    const sig = crypto
      .createSign('RSA-SHA256')
      .update(signingInput)
      .sign(signing.privateKeyPem)
      .toString('base64url');
    return `${signingInput}.${sig}`;
  }

  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const signingInput = `${headerB64}.${bodyB64}`;
  const sig = crypto.createHmac('sha256', signing.secret).update(signingInput).digest('base64url');
  return `${signingInput}.${sig}`;
}

export function verifyAccessToken(token: string, secret: string): AccessTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, bodyB64, sigB64] = parts;
  if (!headerB64 || !bodyB64 || !sigB64) return null;

  const header = decodeJwtHeader(token);
  if (header?.alg !== 'HS256') return null;

  const signingInput = `${headerB64}.${bodyB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(providedSig, expectedSig)) {
    return null;
  }

  return parseClaimsPayload(bodyB64);
}

export function verifyAccessTokenRs256(
  token: string,
  publicKeyInput: string | JwksKeyEntry,
): AccessTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, bodyB64, sigB64] = parts;
  if (!headerB64 || !bodyB64 || !sigB64) return null;

  const header = decodeJwtHeader(token);
  if (header?.alg !== 'RS256') return null;

  try {
    const keyObj =
      typeof publicKeyInput === 'string'
        ? crypto.createPublicKey(publicKeyInput)
        : crypto.createPublicKey({ key: publicKeyInput as unknown as crypto.JsonWebKey, format: 'jwk' });
    const sigBuf = Buffer.from(sigB64, 'base64url');
    const ok = crypto
      .createVerify('RSA-SHA256')
      .update(`${headerB64}.${bodyB64}`)
      .verify(keyObj, sigBuf);
    if (!ok) return null;
    return parseClaimsPayload(bodyB64);
  } catch {
    return null;
  }
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 远程 JWKS 公钥验证器（供企业/个人自有云同步资源节点安全校验官方认证服务签发的 RS256 JWT，无需共享私密 JWT_SECRET）。
 */
export class JwksVerifier {
  private readonly jwksUrl: string;
  private readonly ttlMs: number;
  private readonly fetchImpl: typeof fetch;
  private cachedKeys: JwksKeyEntry[] = [];
  private cachedAt = 0;

  public constructor(
    jwksUrl: string,
    options: { ttlMs?: number; fetchImpl?: typeof fetch } = {},
  ) {
    this.jwksUrl = jwksUrl;
    this.ttlMs = options.ttlMs ?? 5 * 60 * 1000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async loadKeys(forceRefresh = false): Promise<JwksKeyEntry[]> {
    const now = Date.now();
    if (!forceRefresh && this.cachedKeys.length > 0 && now - this.cachedAt < this.ttlMs) {
      return this.cachedKeys;
    }
    try {
      const res = await this.fetchImpl(this.jwksUrl, { method: 'GET' });
      if (!res.ok) return this.cachedKeys;
      const doc = (await res.json()) as Partial<JwksDocument>;
      if (Array.isArray(doc.keys)) {
        this.cachedKeys = doc.keys.filter(
          (k): k is JwksKeyEntry =>
            typeof k === 'object' &&
            k !== null &&
            k.kty === 'RSA' &&
            typeof k.n === 'string' &&
            typeof k.e === 'string' &&
            typeof k.kid === 'string',
        );
        this.cachedAt = now;
      }
    } catch {
      // 网络瞬断时沿用缓存公钥
    }
    return this.cachedKeys;
  }

  public async verify(token: string): Promise<AccessTokenClaims | null> {
    const header = decodeJwtHeader(token);
    if (header?.alg !== 'RS256') return null;

    const tryWithKeys = (keys: JwksKeyEntry[]): AccessTokenClaims | null => {
      const candidates =
        typeof header.kid === 'string' && header.kid !== ''
          ? keys.filter((k) => k.kid === header.kid)
          : keys;
      for (const k of candidates) {
        const verified = verifyAccessTokenRs256(token, k);
        if (verified !== null) return verified;
      }
      return null;
    };

    const keys = await this.loadKeys(false);
    const first = tryWithKeys(keys);
    if (first !== null) return first;

    // 若遇到未知 kid（如官方轮换密钥），强制刷新一次 JWKS 再试
    const refreshed = await this.loadKeys(true);
    return tryWithKeys(refreshed);
  }
}

export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  if (codeVerifier.length < 16 || codeVerifier.length > 128) return false;
  const computed = sha256Base64Url(codeVerifier);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(codeChallenge, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
