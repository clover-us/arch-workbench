import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createCloudAuthVerifier } from './authGuard';
import type { CloudApiConfig } from './config';
import { buildJwksDocument } from './crypto';
import { createAuthRoutes } from './routes/auth';
import { createProjectCommentRoutes } from './routes/comments';
import { createOrgRoutes } from './routes/orgs';
import { createProjectRoutes } from './routes/projects';
import { createProjectShareRoutes, createPublicShareRoutes } from './routes/shares';
import type { EmailSender } from './services/emailService';
import type { GitHubOAuthClient } from './services/githubOAuth';
import type { CloudRepository } from './store/types';

export interface CloudApiAppDeps {
  config: CloudApiConfig;
  store: CloudRepository;
  emailSender: EmailSender;
  githubOAuth: GitHubOAuthClient;
  jwksFetchImpl?: typeof fetch;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

export function createCloudApiApp(deps: CloudApiAppDeps): Hono {
  const app = new Hono();
  const authVerifier = createCloudAuthVerifier(
    deps.config,
    deps.store,
    deps.jwksFetchImpl !== undefined ? { jwksFetchImpl: deps.jwksFetchImpl } : undefined,
  );

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return deps.config.corsOrigins[0] ?? '*';
        if (deps.config.corsOrigins.includes('*') || deps.config.corsOrigins.includes(origin)) {
          return origin;
        }
        return '';
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'If-Match', 'X-ArchWeft-Sync-Token'],
      maxAge: 600,
    }),
  );

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'archweft-cloud-api',
      version: '0.23.0',
      githubOAuthConfigured: deps.githubOAuth.isConfigured(),
      authAlg: deps.config.jwtAlg,
      jwksEnabled: deps.config.jwtPublicKeyPem !== '',
      remoteJwksConfigured: deps.config.authJwksUrl !== '',
      syncTokenRequired: deps.config.syncResourceToken !== '',
    }),
  );

  // 标准 RFC 7517 JWKS 公钥端点：供自有同步资源节点安全验签官方签发的 RS256 Token
  app.get('/.well-known/jwks.json', (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    if (deps.config.jwtPublicKeyPem === '') {
      return c.json({ keys: [] });
    }
    return c.json(buildJwksDocument(deps.config.jwtPublicKeyPem, deps.config.jwtKeyId));
  });

  app.route('/api/v1/auth', createAuthRoutes({ ...deps, authVerifier }));
  app.route('/api/v1/orgs', createOrgRoutes({ ...deps, authVerifier }));
  app.route('/api/v1/projects', createProjectRoutes({ ...deps, authVerifier }));
  app.route('/api/v1/projects', createProjectCommentRoutes({ ...deps, authVerifier }));
  app.route('/api/v1/projects', createProjectShareRoutes({ ...deps, authVerifier }));
  app.route('/api/v1/share', createPublicShareRoutes({ ...deps, authVerifier }));

  // 可选：当配置 WEB_DIST_DIR 时，同源托管 ArchWeft Web 只读分享 SPA（?share=<slug> 零 CORS 直开）
  if (deps.config.webDistDir !== '' && fs.existsSync(deps.config.webDistDir)) {
    const absWebRoot = path.resolve(deps.config.webDistDir);
    app.get('*', (c) => {
      const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
      const safeRel = reqPath.replace(/^\/+/, '');
      const candidate = path.resolve(absWebRoot, safeRel);
      const insideRoot =
        candidate === absWebRoot || candidate.startsWith(`${absWebRoot}${path.sep}`);
      const target =
        insideRoot && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
          ? candidate
          : path.join(absWebRoot, 'index.html');
      if (!fs.existsSync(target)) {
        return c.text('Not Found', 404);
      }
      const ext = path.extname(target).toLowerCase();
      const body = fs.readFileSync(target);
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': MIME_BY_EXT[ext] ?? 'application/octet-stream' },
      });
    });
  }

  return app;
}
