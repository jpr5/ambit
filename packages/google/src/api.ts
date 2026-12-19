/**
 * Calls to Google's APIs with a token that renews itself, and retries the way Google asks: on 429
 * and 5xx with exponential backoff and jitter, honouring Retry-After.
 */
import {
  GoogleAuthError,
  type GoogleEndpoints,
  type OAuthClient,
  refreshAccessToken,
} from "./oauth";

export class GoogleApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null,
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

export type GoogleApi = {
  get<T>(
    url: string,
    params?: Record<string, string | string[] | undefined>,
  ): Promise<T>;
};

export type ApiOptions = {
  client: OAuthClient;
  refreshToken: string;
  endpoints: GoogleEndpoints;
  /** Called when Google hands back a new refresh token, so it can be saved. */
  onRefreshToken?: (token: string) => Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
};

export function googleApi(options: ApiOptions): GoogleApi {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxAttempts = options.maxAttempts ?? 5;
  let refreshToken = options.refreshToken;
  let access: { token: string; expiresAt: number } | null = null;

  async function token(force = false): Promise<string> {
    if (!force && access && access.expiresAt - 60_000 > now())
      return access.token;
    const fresh = await refreshAccessToken(options.client, refreshToken, {
      endpoints: options.endpoints,
      now,
    });
    if (fresh.refreshToken && fresh.refreshToken !== refreshToken) {
      refreshToken = fresh.refreshToken;
      await options.onRefreshToken?.(fresh.refreshToken);
    }
    access = { token: fresh.accessToken, expiresAt: fresh.expiresAt };
    return access.token;
  }

  return {
    async get<T>(
      url: string,
      params: Record<string, string | string[] | undefined> = {},
    ): Promise<T> {
      const target = new URL(url);
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value])
          target.searchParams.append(key, v);
      }
      let renewed = false;
      for (let attempt = 1; ; attempt++) {
        const response = await fetch(target, {
          headers: { authorization: `Bearer ${await token()}` },
        });
        if (response.ok) return (await response.json()) as T;
        const body = (await response.json().catch(() => null)) as {
          error?: {
            message?: string;
            errors?: { reason?: string }[];
            status?: string;
          };
        } | null;
        const reason =
          body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? null;
        if (response.status === 401 && !renewed) {
          renewed = true;
          try {
            await token(true);
          } catch (e) {
            if (e instanceof GoogleAuthError) throw e;
            throw e;
          }
          continue;
        }
        const rateLimited =
          response.status === 429 ||
          (response.status === 403 &&
            (reason === "rateLimitExceeded" ||
              reason === "userRateLimitExceeded"));
        if ((rateLimited || response.status >= 500) && attempt < maxAttempts) {
          const retryAfter = Number(response.headers.get("retry-after"));
          const wait =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : 2 ** (attempt - 1) * 1000;
          await sleep(wait + Math.floor(Math.random() * 250));
          continue;
        }
        throw new GoogleApiError(
          `Google answered ${response.status}${body?.error?.message ? `: ${body.error.message}` : ""}`,
          response.status,
          reason,
        );
      }
    },
  };
}
