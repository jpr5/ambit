/**
 * Signing in to Google from a desktop app: the loopback flow with PKCE (RFC 8252, RFC 7636), as
 * Google documents it for installed apps. Ambit opens the browser at Google's consent page, Google
 * sends the browser back to a server Ambit runs on 127.0.0.1 for a moment, and Ambit trades the
 * code for tokens. The person brings their own OAuth client ("Desktop app" type), so nothing goes
 * through anyone else's project.
 *
 * The OAuth itself is oauth4webapi's: PKCE, the state check, the token requests, the ID token's
 * claims and revocation. What is ours is the loopback server and what Google asks for.
 */
import * as oauth from "oauth4webapi";

export const GOOGLE_SCOPES = [
  "openid",
  "email",
  // Headers and labels only: never a message body or attachment.
  "https://www.googleapis.com/auth/gmail.metadata",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

export type GoogleEndpoints = {
  /** The ID token's `iss`. */
  issuer: string;
  authorize: string;
  token: string;
  revoke: string;
  gmail: string;
  calendar: string;
};

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  issuer: "https://accounts.google.com",
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  gmail: "https://gmail.googleapis.com/gmail/v1",
  calendar: "https://www.googleapis.com/calendar/v3",
};

export type OAuthClient = { clientId: string; clientSecret: string };

export type Tokens = {
  accessToken: string;
  /** When the access token stops working, in ms. */
  expiresAt: number;
  refreshToken: string | null;
  /** The signed-in account's address, from the ID token. */
  email: string | null;
  scopes: string[];
};

export class GoogleAuthError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

function authServer(endpoints: GoogleEndpoints): oauth.AuthorizationServer {
  return {
    issuer: endpoints.issuer,
    authorization_endpoint: endpoints.authorize,
    token_endpoint: endpoints.token,
    revocation_endpoint: endpoints.revoke,
  };
}

/** Plain HTTP only to this computer: a local stand-in for Google in tests. Everything else is HTTPS. */
function requestOptions(endpoints: GoogleEndpoints) {
  const urls = [endpoints.token, endpoints.revoke].map((u) => new URL(u));
  const plain = urls.filter((u) => u.protocol === "http:");
  const local = plain.every(
    (u) => u.hostname === "127.0.0.1" || u.hostname === "localhost",
  );
  return plain.length > 0 && local
    ? { [oauth.allowInsecureRequests]: true }
    : {};
}

function authError(e: unknown): GoogleAuthError {
  if (e instanceof GoogleAuthError) return e;
  if (
    e instanceof oauth.ResponseBodyError ||
    e instanceof oauth.AuthorizationResponseError
  ) {
    const description = e.error_description ? `: ${e.error_description}` : "";
    return new GoogleAuthError(
      `Google refused the sign-in (${e.error})${description}`,
      e.error,
    );
  }
  return new GoogleAuthError(
    `Google sign-in failed: ${e instanceof Error ? e.message : String(e)}`,
    null,
  );
}

function toTokens(result: oauth.TokenEndpointResponse, now: number): Tokens {
  const claims = oauth.getValidatedIdTokenClaims(result);
  return {
    accessToken: result.access_token,
    expiresAt: now + (result.expires_in ?? 3600) * 1000,
    refreshToken: result.refresh_token ?? null,
    email:
      typeof claims?.email === "string" ? claims.email.toLowerCase() : null,
    scopes: typeof result.scope === "string" ? result.scope.split(" ") : [],
  };
}

const PAGE = (title: string, line: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px system-ui;margin:4rem auto;max-width:32rem"><h1>${title}</h1><p>${line}</p></body>`;

export type SignIn = {
  /** Open this in the person's browser. */
  url: string;
  /** Resolves with tokens once Google sends the browser back, or rejects if the person refuses. */
  tokens: Promise<Tokens>;
  /** Stop waiting and close the local server. */
  cancel(): void;
};

/**
 * Start a sign-in. Listens on 127.0.0.1 at a port the system picks, for one answer, for at most
 * `timeoutMs`.
 */
export async function startSignIn(
  client: OAuthClient,
  options: {
    endpoints?: GoogleEndpoints;
    scopes?: readonly string[];
    loginHint?: string;
    timeoutMs?: number;
    now?: () => number;
  } = {},
): Promise<SignIn> {
  const endpoints = options.endpoints ?? GOOGLE_ENDPOINTS;
  const now = options.now ?? Date.now;
  const as = authServer(endpoints);
  const oauthClient: oauth.Client = { client_id: client.clientId };
  const clientAuth = oauth.ClientSecretPost(client.clientSecret);
  const verifier = oauth.generateRandomCodeVerifier();
  const challenge = await oauth.calculatePKCECodeChallenge(verifier);
  const state = oauth.generateRandomState();
  let settle!: { resolve: (t: Tokens) => void; reject: (e: Error) => void };
  const tokens = new Promise<Tokens>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // The answer can come before the caller awaits it (a refusal while the browser is still open).
  tokens.catch(() => undefined);
  let done = false;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/" || done)
        return new Response("Not found", { status: 404 });
      if (url.searchParams.get("state") !== state) {
        return new Response(
          PAGE(
            "Sign-in not recognised",
            "This answer was not for Ambit's sign-in.",
          ),
          {
            status: 400,
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        );
      }
      done = true;
      try {
        const params = oauth.validateAuthResponse(as, oauthClient, url, state);
        const response = await oauth.authorizationCodeGrantRequest(
          as,
          oauthClient,
          clientAuth,
          params,
          redirectUri,
          verifier,
          requestOptions(endpoints),
        );
        const result = toTokens(
          await oauth.processAuthorizationCodeResponse(
            as,
            oauthClient,
            response,
          ),
          now(),
        );
        settle.resolve(result);
        return new Response(
          PAGE(
            "Ambit is connected",
            "You can close this tab and go back to Ambit.",
          ),
          {
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        );
      } catch (e) {
        settle.reject(authError(e));
        return new Response(
          PAGE(
            "Ambit is not connected",
            "Go back to Ambit to see what happened.",
          ),
          {
            status: 400,
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        );
      } finally {
        // Let this page reach the browser before the server goes.
        setTimeout(() => stop(false), 0);
      }
    },
  });
  const redirectUri = `http://127.0.0.1:${server.port}/`;
  const timer = setTimeout(
    () => {
      if (done) return;
      done = true;
      settle.reject(
        new GoogleAuthError("Gave up waiting for Google sign-in", "timeout"),
      );
      stop();
    },
    options.timeoutMs ?? 5 * 60_000,
  );
  const stop = (force = true) => {
    clearTimeout(timer);
    server.stop(force);
  };

  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: (options.scopes ?? GOOGLE_SCOPES).join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    access_type: "offline",
    // Ask every time, so Google hands over a refresh token even to an account that signed in before.
    prompt: "consent",
    include_granted_scopes: "true",
  });
  if (options.loginHint) params.set("login_hint", options.loginHint);

  return {
    url: `${endpoints.authorize}?${params}`,
    tokens,
    cancel: () => {
      if (done) return;
      done = true;
      settle.reject(new GoogleAuthError("Sign-in cancelled", "cancelled"));
      stop();
    },
  };
}

/** A fresh access token from a refresh token. Google may also hand back a new refresh token. */
export async function refreshAccessToken(
  client: OAuthClient,
  refreshToken: string,
  options: { endpoints?: GoogleEndpoints; now?: () => number } = {},
): Promise<Tokens> {
  const endpoints = options.endpoints ?? GOOGLE_ENDPOINTS;
  const as = authServer(endpoints);
  const oauthClient: oauth.Client = { client_id: client.clientId };
  try {
    const response = await oauth.refreshTokenGrantRequest(
      as,
      oauthClient,
      oauth.ClientSecretPost(client.clientSecret),
      refreshToken,
      requestOptions(endpoints),
    );
    return toTokens(
      await oauth.processRefreshTokenResponse(as, oauthClient, response),
      (options.now ?? Date.now)(),
    );
  } catch (e) {
    throw authError(e);
  }
}

/** Tell Google to forget Ambit's access. Best effort: a token already gone is fine. */
export async function revokeToken(
  token: string,
  client: OAuthClient,
  endpoints: GoogleEndpoints = GOOGLE_ENDPOINTS,
): Promise<void> {
  try {
    const response = await oauth.revocationRequest(
      authServer(endpoints),
      { client_id: client.clientId },
      oauth.ClientSecretPost(client.clientSecret),
      token,
      requestOptions(endpoints),
    );
    await oauth.processRevocationResponse(response);
  } catch {
    // Already revoked, or Google unreachable: the keychain entry goes either way.
  }
}
