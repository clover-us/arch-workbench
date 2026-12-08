import type { CloudApiConfig } from './config';
import {
  constantTimeStringEqual,
  JwksVerifier,
  signAccessTokenWithConfig,
  verifyAccessToken,
  verifyAccessTokenRs256,
  type AccessTokenClaims,
} from './crypto';
import type { CloudRepository } from './store/types';

export interface CloudAuthVerifier {
  sign(payload: { sub: string; email: string }): string;
  verifyLocal(token: string): AccessTokenClaims | null;
  verifyForResource(
    authHeader: string | undefined,
    syncTokenHeader: string | undefined,
  ): Promise<AccessTokenClaims | null>;
}

function extractBearer(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

export function createCloudAuthVerifier(
  config: CloudApiConfig,
  store: CloudRepository,
  options: { jwksFetchImpl?: typeof fetch } = {},
): CloudAuthVerifier {
  const jwksVerifier =
    config.authJwksUrl !== ''
      ? new JwksVerifier(
          config.authJwksUrl,
          options.jwksFetchImpl !== undefined ? { fetchImpl: options.jwksFetchImpl } : undefined,
        )
      : null;

  const verifyLocal = (token: string): AccessTokenClaims | null => {
    if (config.jwtPublicKeyPem !== '') {
      const rsClaims = verifyAccessTokenRs256(token, config.jwtPublicKeyPem);
      if (rsClaims !== null) return rsClaims;
    }
    return verifyAccessToken(token, config.jwtSecret);
  };

  return {
    sign(payload) {
      return signAccessTokenWithConfig(
        payload,
        {
          alg: config.jwtAlg,
          secret: config.jwtSecret,
          ...(config.jwtPrivateKeyPem !== '' ? { privateKeyPem: config.jwtPrivateKeyPem } : {}),
          ...(config.jwtPublicKeyPem !== '' ? { publicKeyPem: config.jwtPublicKeyPem } : {}),
          keyId: config.jwtKeyId,
        },
        config.accessTokenTtlSeconds,
      );
    },

    verifyLocal,

    async verifyForResource(authHeader, syncTokenHeader) {
      if (config.syncResourceToken !== '') {
        if (!syncTokenHeader || !constantTimeStringEqual(syncTokenHeader.trim(), config.syncResourceToken)) {
          return null;
        }
      }

      const token = extractBearer(authHeader);
      if (token === null) return null;

      // 1. 优先尝试本地公钥 / 密钥验签（官方一体部署或同密钥场景）
      const localClaims = verifyLocal(token);
      if (localClaims !== null) {
        return localClaims;
      }

      // 2. 自有同步资源节点：通过官方 /.well-known/jwks.json 公钥无密钥共享验签，并幂等确保影子用户记录存在
      if (jwksVerifier !== null) {
        const remoteClaims = await jwksVerifier.verify(token);
        if (remoteClaims !== null) {
          await store.ensureExternalUser({ id: remoteClaims.sub, email: remoteClaims.email });
          return remoteClaims;
        }
      }

      return null;
    },
  };
}
