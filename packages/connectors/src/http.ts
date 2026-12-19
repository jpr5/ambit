/**
 * Calls to a provider's API with a token that renews itself, retried the way Google and Microsoft
 * both ask: on 429 and 5xx, with exponential backoff and jitter, honouring Retry-After.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type Api = {
  /** GET a URL (a full one, such as a next-page link, or one with `params` added) as JSON. */
  get<T>(
    url: string,
    params?: Record<string, string | string[] | undefined>,
    headers?: Record<string, string>,
  ): Promise<T>;
};

export type FreshToken = {
  accessToken: string;
  expiresAt: number;
  refreshToken: string | null;
};

/**
 * An access token that renews itself a minute before it runs out, or at once when `force` is set
 * (after a 401). A new refresh token handed back with it is passed to `onRefreshToken` to be saved.
 */
export function renewingToken(options: {
  refreshToken: string;
  refresh: (refreshToken: string) => Promise<FreshToken>;
  onRefreshToken?: (token: string) => Promise<void>;
  now?: () => number;
}): (force: boolean) => Promise<string> {
  const now = options.now ?? Date.now;
  let refreshToken = options.refreshToken;
  let access: { token: string; expiresAt: number } | null = null;
  return async (force) => {
    if (!force && access && access.expiresAt - 60_000 > now())
      return access.token;
    const fresh = await options.refresh(refreshToken);
    if (fresh.refreshToken && fresh.refreshToken !== refreshToken) {
      refreshToken = fresh.refreshToken;
      await options.onRefreshToken?.(fresh.refreshToken);
    }
    access = { token: fresh.accessToken, expiresAt: fresh.expiresAt };
    return access.token;
  };
}

type ErrorBody = {
  error?: {
    message?: string;
    code?: string;
    status?: string;
    errors?: { reason?: string }[];
  };
} | null;

export function authorizedApi(options: {
  /** The provider's name, for error messages. */
  service: string;
  token: (force: boolean) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
}): Api {
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxAttempts = options.maxAttempts ?? 5;
  return {
    async get<T>(
      url: string,
      params: Record<string, string | string[] | undefined> = {},
      headers = {},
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
          headers: {
            ...headers,
            authorization: `Bearer ${await options.token(false)}`,
          },
        });
        if (response.ok) return (await response.json()) as T;
        const body = (await response.json().catch(() => null)) as ErrorBody;
        // Google names the reason in errors[0].reason or status; Microsoft Graph in code.
        const reason =
          body?.error?.errors?.[0]?.reason ??
          body?.error?.status ??
          body?.error?.code ??
          null;
        if (response.status === 401 && !renewed) {
          renewed = true;
          await options.token(true);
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
        throw new ApiError(
          `${options.service} answered ${response.status}${body?.error?.message ? `: ${body.error.message}` : ""}`,
          response.status,
          reason,
        );
      }
    },
  };
}
