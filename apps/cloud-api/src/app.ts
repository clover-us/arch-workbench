import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { CloudApiConfig } from './config';
import { createAuthRoutes } from './routes/auth';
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
}

export function createCloudApiApp(deps: CloudApiAppDeps): Hono {
  const app = new Hono();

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
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'If-Match'],
      maxAge: 600,
    }),
  );

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'archweft-cloud-api',
      version: '0.20.5',
      githubOAuthConfigured: deps.githubOAuth.isConfigured(),
    }),
  );

  app.route('/api/v1/auth', createAuthRoutes(deps));
  app.route('/api/v1/projects', createProjectRoutes(deps));
  app.route('/api/v1/projects', createProjectShareRoutes(deps));
  app.route('/api/v1/share', createPublicShareRoutes(deps));

  return app;
}
