/**
 * Signing in to Microsoft 365 or Outlook.com from a desktop app, as Microsoft documents it for
 * public clients: the person registers their own app in Microsoft Entra ("Mobile and desktop
 * applications", redirect http://localhost), and Ambit signs in with PKCE and no secret. Microsoft
 * ignores the port when matching a localhost redirect, so the loopback server can take any.
 *
 * No `openid` scope: the account is read from Graph's /me, so there is no ID token whose issuer
 * would differ per tenant.
 */
import * as oauth from "oauth4webapi";
import { allowLoopbackHttp, listenForAnswer, SignInError } from "../loopback";

export const MICROSOFT_SCOPES = [
  "offline_access",
  "User.Read",
  // Mail without its body, preview or attachments.
  "Mail.ReadBasic",
  "Calendars.Read",
] as const;

export type MicrosoftEndpoints = {
  authorize: string;
  token: string;
  graph: string;
};

/** `common` takes work, school and personal accounts; a tenant id or domain limits it to one. */
export function microsoftEndpoints(tenant = "common"): MicrosoftEndpoints {
  const base = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
  return {
    authorize: `${base}/authorize`,
    token: `${base}/token`,
    graph: "https://graph.microsoft.com/v1.0",
  };
}

/** The person's own app registration: a public client, so an id and no secret. */
export type MicrosoftClient = { clientId: string; tenant?: string };

export type MicrosoftTokens = {
  accessToken: string;
  expiresAt: number;
  refreshToken: string | null;
  scopes: string[];
};

function authServer(endpoints: MicrosoftEndpoints): oauth.AuthorizationServer {
  return {
    issuer: new URL(endpoints.authorize).origin,
    authorization_endpoint: endpoints.authorize,
    token_endpoint: endpoints.token,
  };
}

function requestOptions(endpoints: MicrosoftEndpoints) {
  return allowLoopbackHttp([endpoints.token])
    ? { [oauth.allowInsecureRequests]: true }
    : {};
}

function authError(e: unknown): SignInError {
  if (e instanceof SignInError) return e;
  if (
    e instanceof oauth.ResponseBodyError ||
    e instanceof oauth.AuthorizationResponseError
  ) {
    // Microsoft's descriptions start with an AADSTS code that says exactly what to fix.
    const description = e.error_description
      ? `: ${e.error_description.split("\n")[0]}`
      : "";
    return new SignInError(
      `Microsoft refused the sign-in (${e.error})${description}`,
      e.error,
    );
  }
  return new SignInError(
    `Microsoft sign-in failed: ${e instanceof Error ? e.message : String(e)}`,
  );
}

function toTokens(
  result: oauth.TokenEndpointResponse,
  now: number,
): MicrosoftTokens {
  return {
    accessToken: result.access_token,
    expiresAt: now + (result.expires_in ?? 3600) * 1000,
    refreshToken: result.refresh_token ?? null,
    scopes: typeof result.scope === "string" ? result.scope.split(" ") : [],
  };
}

export type MicrosoftSignIn = {
  url: string;
  tokens: Promise<MicrosoftTokens>;
  cancel(): void;
};

export async function startMicrosoftSignIn(
  client: MicrosoftClient,
  options: {
    endpoints?: MicrosoftEndpoints;
    loginHint?: string;
    timeoutMs?: number;
    now?: () => number;
  } = {},
): Promise<MicrosoftSignIn> {
  const endpoints = options.endpoints ?? microsoftEndpoints(client.tenant);
  const now = options.now ?? Date.now;
  const as = authServer(endpoints);
  const oauthClient: oauth.Client = { client_id: client.clientId };
  const verifier = oauth.generateRandomCodeVerifier();
  const challenge = await oauth.calculatePKCECodeChallenge(verifier);
  const state = oauth.generateRandomState();
  const loopback = listenForAnswer<MicrosoftTokens>({
    state,
    provider: "Microsoft",
    redirectHost: "localhost",
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    handle: async (answer, redirectUri) => {
      try {
        const params = oauth.validateAuthResponse(
          as,
          oauthClient,
          answer,
          state,
        );
        const response = await oauth.authorizationCodeGrantRequest(
          as,
          oauthClient,
          oauth.None(),
          params,
          redirectUri,
          verifier,
          requestOptions(endpoints),
        );
        return toTokens(
          await oauth.processAuthorizationCodeResponse(
            as,
            oauthClient,
            response,
          ),
          now(),
        );
      } catch (e) {
        throw authError(e);
      }
    },
  });
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: loopback.redirectUri,
    response_type: "code",
    response_mode: "query",
    scope: MICROSOFT_SCOPES.join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    prompt: "select_account",
  });
  if (options.loginHint) params.set("login_hint", options.loginHint);
  return {
    url: `${endpoints.authorize}?${params}`,
    tokens: loopback.result,
    cancel: loopback.cancel,
  };
}

/** A fresh access token. Microsoft hands back a new refresh token each time; keep it. */
export async function refreshMicrosoftToken(
  client: MicrosoftClient,
  refreshToken: string,
  options: { endpoints?: MicrosoftEndpoints; now?: () => number } = {},
): Promise<MicrosoftTokens> {
  const endpoints = options.endpoints ?? microsoftEndpoints(client.tenant);
  const as = authServer(endpoints);
  const oauthClient: oauth.Client = { client_id: client.clientId };
  try {
    const response = await oauth.refreshTokenGrantRequest(
      as,
      oauthClient,
      oauth.None(),
      refreshToken,
      {
        ...requestOptions(endpoints),
        additionalParameters: { scope: MICROSOFT_SCOPES.join(" ") },
      },
    );
    return toTokens(
      await oauth.processRefreshTokenResponse(as, oauthClient, response),
      (options.now ?? Date.now)(),
    );
  } catch (e) {
    throw authError(e);
  }
}
