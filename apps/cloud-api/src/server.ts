import { serve } from '@hono/node-server';
import { createCloudApiApp } from './app';
import { loadCloudApiConfig } from './config';
import { createEmailSender } from './services/emailService';
import { createGitHubOAuthClient } from './services/githubOAuth';
import { InMemoryCloudStore } from './store/memoryStore';
import { PostgresRedisCloudStore } from './store/pgStore';
import type { CloudRepository } from './store/types';

async function bootstrap(): Promise<void> {
  const config = loadCloudApiConfig();
  let store: CloudRepository;

  if (config.databaseUrl !== '') {
    const pgStore = new PostgresRedisCloudStore(config.databaseUrl, config.redisUrl);
    await pgStore.runMigrations();
    store = pgStore;
    process.stdout.write('[ArchWeft Cloud API] Connected to PostgreSQL + Redis store.\n');
  } else {
    store = new InMemoryCloudStore();
    process.stdout.write(
      '[ArchWeft Cloud API] DATABASE_URL not set; running with ephemeral InMemoryCloudStore (dev mode).\n',
    );
  }

  const app = createCloudApiApp({
    config,
    store,
    emailSender: createEmailSender(config),
    githubOAuth: createGitHubOAuthClient(config),
  });

  serve({ fetch: app.fetch, port: config.port }, (info) => {
    process.stdout.write(
      `[ArchWeft Cloud API] Listening on http://0.0.0.0:${info.port} (public: ${config.publicApiUrl})\n`,
    );
  });
}

bootstrap().catch((err) => {
  process.stderr.write(`[ArchWeft Cloud API] Fatal startup error: ${String(err)}\n`);
  process.exit(1);
});
