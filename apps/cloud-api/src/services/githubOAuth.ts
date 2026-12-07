import type { CloudApiConfig } from '../config';

export interface GitHubUserProfile {
  providerUserId: string;
  login: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
}

export interface GitHubOAuthClient {
  isConfigured(): boolean;
  buildAuthorizeUrl(state: string): string;
  exchangeCodeForProfile(code: string): Promise<GitHubUserProfile>;
}

export function createGitHubOAuthClient(config: CloudApiConfig): GitHubOAuthClient {
  const callbackUrl = `${config.publicApiUrl}/api/v1/auth/github/callback`;

  return {
    isConfigured() {
      return config.githubClientId !== '' && config.githubClientSecret !== '';
    },

    buildAuthorizeUrl(state) {
      const params = new URLSearchParams({
        client_id: config.githubClientId,
        redirect_uri: callbackUrl,
        scope: 'read:user user:email',
        state,
      });
      return `https://github.com/login/oauth/authorize?${params.toString()}`;
    },

    async exchangeCodeForProfile(code) {
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'archweft-cloud-api',
        },
        body: JSON.stringify({
          client_id: config.githubClientId,
          client_secret: config.githubClientSecret,
          code,
          redirect_uri: callbackUrl,
        }),
      });
      if (!tokenRes.ok) {
        throw new Error(`GitHub token exchange failed (${tokenRes.status})`);
      }
      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      };
      if (!tokenJson.access_token) {
        throw new Error(tokenJson.error_description ?? tokenJson.error ?? 'Missing GitHub access_token');
      }

      const authHeaders = {
        Authorization: `Bearer ${tokenJson.access_token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'archweft-cloud-api',
      };

      const userRes = await fetch('https://api.github.com/user', { headers: authHeaders });
      if (!userRes.ok) {
        throw new Error(`GitHub user fetch failed (${userRes.status})`);
      }
      const ghUser = (await userRes.json()) as {
        id: number;
        login: string;
        name?: string | null;
        email?: string | null;
        avatar_url?: string | null;
      };

      let email = ghUser.email?.trim().toLowerCase() ?? '';
      if (email === '') {
        const emailsRes = await fetch('https://api.github.com/user/emails', {
          headers: authHeaders,
        });
        if (emailsRes.ok) {
          const emails = (await emailsRes.json()) as Array<{
            email: string;
            primary: boolean;
            verified: boolean;
          }>;
          const primaryVerified =
            emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
          if (primaryVerified !== undefined) {
            email = primaryVerified.email.trim().toLowerCase();
          }
        }
      }
      if (email === '') {
        email = `${ghUser.id}+${ghUser.login.toLowerCase()}@users.noreply.github.com`;
      }

      return {
        providerUserId: String(ghUser.id),
        login: ghUser.login,
        displayName: (ghUser.name?.trim() || ghUser.login).slice(0, 64),
        email,
        avatarUrl: ghUser.avatar_url ?? null,
      };
    },
  };
}
