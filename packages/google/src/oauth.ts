/**
 * Signing in to Google from a desktop app: the loopback flow with PKCE (RFC 8252, RFC 7636), as
 * Google documents it for installed apps. Ambit opens the browser at Google's consent page, Google
 * sends the browser back to a server Ambit runs on 127.0.0.1 for a moment, and Ambit trades the
 * code for tokens. The person brings their own OAuth client ("Desktop app" type), so nothing goes
 * through anyone else's project.
 */

export const GOOGLE_SCOPES = [
  "openid",
  "email",
  // Headers and labels only: never a message body or attachment.
  "https://www.googleapis.com/auth/gmail.metadata",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

export type GoogleEndpoints = {
  authorize: string;
  token: string;
  revoke: string;
  gmail: string;
  calendar: string;
};

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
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

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64url(new Uint8Array(digest));
}

/** The email claim from an ID token. The token came straight from Google over TLS, so it is read, not verified. */
function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  const payload = idToken.split(".")[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(
      atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    );
    return typeof json.email === "string" ? json.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function tokenRequest(
  endpoints: GoogleEndpoints,
  body: Record<string, string>,
  now: number,
): Promise<Tokens> {
  const response = await fetch(endpoints.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    const code = typeof json.error === "string" ? json.error : null;
    const description =
      typeof json.error_description === "string"
        ? `: ${json.error_description}`
        : "";
    throw new GoogleAuthError(
      `Google refused the sign-in (${code ?? response.status})${description}`,
      code,
    );
  }
  return {
    accessToken: String(json.access_token),
    expiresAt: now + Number(json.expires_in ?? 3600) * 1000,
    refreshToken:
      typeof json.refresh_token === "string" ? json.refresh_token : null,
    email: emailFromIdToken(json.id_token),
    scopes: typeof json.scope === "string" ? json.scope.split(" ") : [],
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
  const verifier = randomToken(48);
  const challenge = await challengeFor(verifier);
  const state = randomToken(16);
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
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      try {
        if (error || !code)
          throw new GoogleAuthError(
            `Google sign-in did not finish (${error ?? "no code"})`,
            error,
          );
        const result = await tokenRequest(
          endpoints,
          {
            grant_type: "authorization_code",
            code,
            code_verifier: verifier,
            client_id: client.clientId,
            client_secret: client.clientSecret,
            redirect_uri: redirectUri,
          },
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
        settle.reject(e instanceof Error ? e : new Error(String(e)));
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
export function refreshAccessToken(
  client: OAuthClient,
  refreshToken: string,
  options: { endpoints?: GoogleEndpoints; now?: () => number } = {},
): Promise<Tokens> {
  return tokenRequest(
    options.endpoints ?? GOOGLE_ENDPOINTS,
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    },
    (options.now ?? Date.now)(),
  );
}

/** Tell Google to forget Ambit's access. Best effort: a token already gone is fine. */
export async function revokeToken(
  token: string,
  endpoints: GoogleEndpoints = GOOGLE_ENDPOINTS,
): Promise<void> {
  await fetch(endpoints.revoke, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  }).catch(() => undefined);
}
