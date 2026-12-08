import type {
  CloudAuthSessionPayload,
  CloudClientPlatform,
  CloudProjectSnapshot,
  CloudProjectSummary,
  CloudPublicSharePayload,
  CloudPushConflictPayload,
  CloudShareLink,
  CloudUser,
  EmailOtpPurpose,
} from '../core/storage/cloudContract';

const SOURCE_CONFIG_STORAGE_KEY = 'archweft_cloud_source_v1';
const LEGACY_SERVER_URL_STORAGE_KEY = 'archweft_cloud_server_url_v1';
const SESSION_STORAGE_KEY = 'archweft_cloud_session_v1';

export type CloudSourceMode = 'official' | 'custom';

export interface CloudSourceConfig {
  sourceMode: CloudSourceMode;
  customServerUrl: string;
}

const ENV_OFFICIAL_CLOUD_URL =
  typeof import.meta !== 'undefined' &&
  typeof (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[
    'VITE_ARCHWEFT_CLOUD_URL'
  ] === 'string'
    ? (import.meta as unknown as { env: Record<string, string | undefined> }).env[
        'VITE_ARCHWEFT_CLOUD_URL'
      ] ?? ''
    : '';

const ENV_OFFICIAL_AUTH_URL =
  typeof import.meta !== 'undefined' &&
  typeof (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[
    'VITE_ARCHWEFT_AUTH_URL'
  ] === 'string'
    ? (import.meta as unknown as { env: Record<string, string | undefined> }).env[
        'VITE_ARCHWEFT_AUTH_URL'
      ] ?? ''
    : '';

/** 官方默认云同步资源平台地址（可在设置中切换为自有源） */
export const OFFICIAL_CLOUD_API_URL = normalizeCloudServerUrl(
  ENV_OFFICIAL_CLOUD_URL !== '' ? ENV_OFFICIAL_CLOUD_URL : 'https://cloud.archweft.com',
);

/** 官方统一账号认证后端地址（固定官方，禁止运行时由用户自定义替换） */
export const OFFICIAL_AUTH_API_URL = normalizeCloudServerUrl(
  ENV_OFFICIAL_AUTH_URL !== '' ? ENV_OFFICIAL_AUTH_URL : OFFICIAL_CLOUD_API_URL,
);

export interface PersistedCloudSession {
  user: CloudUser;
  accessToken: string;
  refreshToken: string;
}

export class CloudApiError extends Error {
  public readonly status: number;
  public readonly code: string | undefined;
  public readonly payload: unknown;

  public constructor(message: string, status: number, code?: string, payload?: unknown) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function normalizeCloudServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed === '') return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function resolveEffectiveCloudServerUrl(config: CloudSourceConfig): string {
  if (config.sourceMode === 'custom') {
    return normalizeCloudServerUrl(config.customServerUrl);
  }
  return OFFICIAL_CLOUD_API_URL;
}

export function loadSavedCloudSourceConfig(): CloudSourceConfig {
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      const raw = window.localStorage.getItem(SOURCE_CONFIG_STORAGE_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw) as Partial<CloudSourceConfig>;
        const mode: CloudSourceMode = parsed.sourceMode === 'custom' ? 'custom' : 'official';
        const customUrl =
          typeof parsed.customServerUrl === 'string'
            ? normalizeCloudServerUrl(parsed.customServerUrl)
            : '';
        return { sourceMode: mode, customServerUrl: customUrl };
      }
      const legacyUrl = window.localStorage.getItem(LEGACY_SERVER_URL_STORAGE_KEY);
      if (legacyUrl !== null && legacyUrl.trim() !== '') {
        const norm = normalizeCloudServerUrl(legacyUrl);
        if (norm !== OFFICIAL_CLOUD_API_URL) {
          return { sourceMode: 'custom', customServerUrl: norm };
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return { sourceMode: 'official', customServerUrl: '' };
}

export function saveCloudSourceConfig(config: CloudSourceConfig): CloudSourceConfig {
  const normalized: CloudSourceConfig = {
    sourceMode: config.sourceMode === 'custom' ? 'custom' : 'official',
    customServerUrl: normalizeCloudServerUrl(config.customServerUrl),
  };
  try {
    if (typeof window !== 'undefined' && window.localStorage !== undefined) {
      window.localStorage.setItem(SOURCE_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
      window.localStorage.removeItem(LEGACY_SERVER_URL_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
}

export function loadSavedCloudServerUrl(): string {
  return resolveEffectiveCloudServerUrl(loadSavedCloudSourceConfig());
}

export function saveCloudServerUrl(url: string): string {
  const normalized = normalizeCloudServerUrl(url);
  if (normalized === '' || normalized === OFFICIAL_CLOUD_API_URL) {
    const saved = saveCloudSourceConfig({ sourceMode: 'official', customServerUrl: '' });
    return resolveEffectiveCloudServerUrl(saved);
  }
  const saved = saveCloudSourceConfig({ sourceMode: 'custom', customServerUrl: normalized });
  return resolveEffectiveCloudServerUrl(saved);
}

export async function pingCloudServerHealth(serverUrl: string): Promise<{
  ok: boolean;
  latencyMs: number;
  version?: string;
  githubOAuthConfigured?: boolean;
  error?: string;
}> {
  const norm = normalizeCloudServerUrl(serverUrl);
  if (norm === '') {
    return { ok: false, latencyMs: 0, error: 'Server URL is empty' };
  }
  const t0 = performance.now();
  try {
    const res = await fetch(`${norm}/health`, { method: 'GET' });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    if (!res.ok) {
      return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      ok?: boolean;
      version?: string;
      githubOAuthConfigured?: boolean;
    };
    return {
      ok: json.ok !== false,
      latencyMs,
      ...(typeof json.version === 'string' ? { version: json.version } : {}),
      ...(typeof json.githubOAuthConfigured === 'boolean'
        ? { githubOAuthConfigured: json.githubOAuthConfigured }
        : {}),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function loadSavedCloudSession(): PersistedCloudSession | null {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return null;
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedCloudSession>;
    if (
      parsed.user !== undefined &&
      typeof parsed.accessToken === 'string' &&
      typeof parsed.refreshToken === 'string'
    ) {
      return parsed as PersistedCloudSession;
    }
  } catch {
    // ignore corrupt session
  }
  return null;
}

export function saveCloudSession(session: PersistedCloudSession | null): void {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return;
    if (session === null) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage errors
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function createPkcePair(): Promise<{ codeVerifier: string; codeChallenge: string }> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const codeVerifier = bytesToBase64Url(randomBytes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  const codeChallenge = bytesToBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

export class CloudApiClient {
  private readonly authServerUrl: string;
  private syncServerUrl: string;
  private session: PersistedCloudSession | null;

  public constructor(
    syncServerUrl: string,
    session: PersistedCloudSession | null = null,
    authServerUrl: string = OFFICIAL_AUTH_API_URL,
  ) {
    this.authServerUrl = normalizeCloudServerUrl(authServerUrl) || OFFICIAL_AUTH_API_URL;
    this.syncServerUrl = normalizeCloudServerUrl(syncServerUrl);
    this.session = session;
  }

  public getAuthServerUrl(): string {
    return this.authServerUrl;
  }

  public getSyncServerUrl(): string {
    return this.syncServerUrl;
  }

  public setSyncServerUrl(url: string): void {
    this.syncServerUrl = normalizeCloudServerUrl(url);
  }

  public setServerUrl(url: string): void {
    this.setSyncServerUrl(url);
  }

  public setSession(session: PersistedCloudSession | null): void {
    this.session = session;
  }

  public getSession(): PersistedCloudSession | null {
    return this.session;
  }

  private requireBaseUrl(target: 'auth' | 'sync', overrideBaseUrl?: string): string {
    if (overrideBaseUrl !== undefined && overrideBaseUrl.trim() !== '') {
      return normalizeCloudServerUrl(overrideBaseUrl);
    }
    if (target === 'auth') {
      return this.authServerUrl;
    }
    if (this.syncServerUrl === '') {
      throw new CloudApiError(
        'Cloud sync resource URL is not configured (e.g. http://localhost:8787).',
        0,
        'E_NO_CLOUD_URL',
      );
    }
    return this.syncServerUrl;
  }

  private async requestJson<T>(
    path: string,
    options: {
      target?: 'auth' | 'sync';
      baseUrlOverride?: string;
      method?: string;
      body?: unknown;
      auth?: boolean;
      retryRefresh?: boolean;
    } = {},
  ): Promise<T> {
    const target = options.target ?? 'sync';
    const base = this.requireBaseUrl(target, options.baseUrlOverride);
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.auth === true && this.session !== null) {
      headers['Authorization'] = `Bearer ${this.session.accessToken}`;
    }

    const res = await fetch(`${base}${path}`, {
      method: options.method ?? 'GET',
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });

    if (res.status === 401 && options.auth === true && options.retryRefresh !== false && this.session !== null) {
      const refreshed = await this.tryRefreshSession();
      if (refreshed !== null) {
        return this.requestJson<T>(path, { ...options, retryRefresh: false });
      }
    }

    const text = await res.text();
    let json: unknown = {};
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        json = { error: text };
      }
    }

    if (!res.ok) {
      const rec =
        typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
      const msg =
        typeof rec['error'] === 'string' ? rec['error'] : `Cloud request failed (${res.status})`;
      const code = typeof rec['code'] === 'string' ? rec['code'] : undefined;
      throw new CloudApiError(msg, res.status, code, json);
    }

    return json as T;
  }

  public async tryRefreshSession(): Promise<PersistedCloudSession | null> {
    if (this.session === null) return null;
    try {
      const payload = await this.requestJson<CloudAuthSessionPayload>('/api/v1/auth/refresh', {
        target: 'auth',
        method: 'POST',
        body: { refreshToken: this.session.refreshToken },
        auth: false,
        retryRefresh: false,
      });
      const next: PersistedCloudSession = {
        user: payload.user,
        accessToken: payload.accessToken,
        refreshToken: payload.refreshToken,
      };
      this.session = next;
      saveCloudSession(next);
      return next;
    } catch {
      this.session = null;
      saveCloudSession(null);
      return null;
    }
  }

  public async getAuthProviders(): Promise<{ email: boolean; github: boolean }> {
    return this.requestJson('/api/v1/auth/providers', { target: 'auth' });
  }

  public async sendEmailOtp(
    email: string,
    purpose: EmailOtpPurpose,
  ): Promise<{ ok: true; expiresInSeconds: number; sentVia: string }> {
    return this.requestJson('/api/v1/auth/email/send-code', {
      target: 'auth',
      method: 'POST',
      body: { email, purpose },
    });
  }

  public async registerWithEmail(input: {
    email: string;
    code: string;
    password: string;
    displayName?: string;
    platform: CloudClientPlatform;
  }): Promise<CloudAuthSessionPayload> {
    const res = await this.requestJson<CloudAuthSessionPayload>('/api/v1/auth/email/register', {
      target: 'auth',
      method: 'POST',
      body: input,
    });
    const next: PersistedCloudSession = {
      user: res.user,
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
    };
    this.session = next;
    saveCloudSession(next);
    return res;
  }

  public async loginWithEmail(input: {
    email: string;
    password?: string;
    code?: string;
    platform: CloudClientPlatform;
  }): Promise<CloudAuthSessionPayload> {
    const res = await this.requestJson<CloudAuthSessionPayload>('/api/v1/auth/email/login', {
      target: 'auth',
      method: 'POST',
      body: input,
    });
    const next: PersistedCloudSession = {
      user: res.user,
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
    };
    this.session = next;
    saveCloudSession(next);
    return res;
  }

  public async exchangeGitHubAuthCode(input: {
    code: string;
    codeVerifier?: string;
  }): Promise<CloudAuthSessionPayload> {
    const res = await this.requestJson<CloudAuthSessionPayload>('/api/v1/auth/github/exchange', {
      target: 'auth',
      method: 'POST',
      body: input,
    });
    const next: PersistedCloudSession = {
      user: res.user,
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
    };
    this.session = next;
    saveCloudSession(next);
    return res;
  }

  public async getMe(): Promise<{ user: CloudUser }> {
    return this.requestJson('/api/v1/auth/me', { target: 'auth', auth: true });
  }

  public async logout(): Promise<void> {
    const refreshToken = this.session?.refreshToken;
    this.session = null;
    saveCloudSession(null);
    if (refreshToken !== undefined) {
      try {
        await this.requestJson('/api/v1/auth/logout', {
          target: 'auth',
          method: 'POST',
          body: { refreshToken },
        });
      } catch {
        // ignore network errors on logout
      }
    }
  }

  public async listProjects(): Promise<CloudProjectSummary[]> {
    const res = await this.requestJson<{ projects: CloudProjectSummary[] }>('/api/v1/projects', {
      auth: true,
    });
    return res.projects;
  }

  public async createProject(input: {
    name?: string;
    description?: string;
    files: Record<string, string>;
  }): Promise<CloudProjectSnapshot> {
    return this.requestJson<CloudProjectSnapshot>('/api/v1/projects', {
      method: 'POST',
      body: input,
      auth: true,
    });
  }

  public async getProjectSnapshot(projectId: string): Promise<CloudProjectSnapshot> {
    return this.requestJson<CloudProjectSnapshot>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/snapshot`,
      { auth: true },
    );
  }

  public async pushProjectSnapshot(input: {
    projectId: string;
    baseRevision: number;
    name?: string;
    description?: string;
    message?: string;
    files: Record<string, string>;
  }): Promise<
    | { ok: true; snapshot: CloudProjectSnapshot }
    | { ok: false; conflict: CloudPushConflictPayload }
  > {
    try {
      const snapshot = await this.requestJson<CloudProjectSnapshot>(
        `/api/v1/projects/${encodeURIComponent(input.projectId)}/snapshot`,
        {
          method: 'PUT',
          body: {
            baseRevision: input.baseRevision,
            name: input.name,
            description: input.description,
            message: input.message,
            files: input.files,
          },
          auth: true,
        },
      );
      return { ok: true, snapshot };
    } catch (err) {
      if (err instanceof CloudApiError && err.status === 409 && err.code === 'E_REVISION_CONFLICT') {
        return { ok: false, conflict: err.payload as CloudPushConflictPayload };
      }
      throw err;
    }
  }

  public async deleteProject(projectId: string): Promise<void> {
    await this.requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
      auth: true,
    });
  }

  public async listShareLinks(projectId: string): Promise<CloudShareLink[]> {
    const res = await this.requestJson<{ shares: CloudShareLink[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/shares`,
      { auth: true },
    );
    return res.shares;
  }

  public async createShareLink(input: {
    projectId: string;
    title?: string;
    pinCurrentRevision?: boolean;
    expiresInDays?: number | null;
  }): Promise<{ share: CloudShareLink; shareUrl: string }> {
    return this.requestJson(
      `/api/v1/projects/${encodeURIComponent(input.projectId)}/shares`,
      {
        method: 'POST',
        body: {
          title: input.title,
          pinCurrentRevision: input.pinCurrentRevision,
          expiresInDays: input.expiresInDays,
        },
        auth: true,
      },
    );
  }

  public async revokeShareLink(projectId: string, shareId: string): Promise<void> {
    await this.requestJson(
      `/api/v1/projects/${encodeURIComponent(projectId)}/shares/${encodeURIComponent(shareId)}`,
      { method: 'DELETE', auth: true },
    );
  }

  public async fetchPublicShare(
    slug: string,
    baseUrlOverride?: string,
  ): Promise<CloudPublicSharePayload> {
    return this.requestJson<CloudPublicSharePayload>(
      `/api/v1/share/${encodeURIComponent(slug)}`,
      {
        target: 'sync',
        auth: false,
        ...(baseUrlOverride !== undefined && baseUrlOverride.trim() !== ''
          ? { baseUrlOverride }
          : {}),
      },
    );
  }
}
