/**
 * Connecting a Google account and syncing it, with tokens kept in the keychain. The CLI and the MCP
 * server call these; a hosted service would call them with its own Secrets.
 */
import type { Scope } from "@ambit/core";
import type { AmbitStore, Connection } from "@ambit/store";
import { googleApi } from "./api";
import { SignInError } from "../loopback";
import {
  GOOGLE_ENDPOINTS,
  type GoogleEndpoints,
  type OAuthClient,
  revokeToken,
  startSignIn,
} from "./oauth";
import { type Secrets, secretNames } from "../secrets";
import { type SyncOptions, type SyncReport, syncGoogle } from "./sync";

export type ConnectOptions = {
  endpoints?: GoogleEndpoints;
  /** Shows the person the sign-in address: opens their browser, or prints it. */
  open: (url: string) => void | Promise<void>;
  loginHint?: string;
  timeoutMs?: number;
};

/** Sign in with the person's own OAuth client and record the account. Returns the connection. */
export async function connectGoogle(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  client: OAuthClient,
  options: ConnectOptions,
): Promise<Connection> {
  const endpoints = options.endpoints ?? GOOGLE_ENDPOINTS;
  const signIn = await startSignIn(client, {
    endpoints,
    ...(options.loginHint ? { loginHint: options.loginHint } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  await options.open(signIn.url);
  const tokens = await signIn.tokens;
  if (!tokens.email)
    throw new SignInError(
      "Google did not say which account signed in",
      "no_email",
    );
  if (!tokens.refreshToken) {
    throw new SignInError(
      "Google did not hand over a refresh token; remove Ambit's access and try again",
      "no_refresh_token",
    );
  }
  const missing = ["gmail.metadata", "calendar.readonly"].filter(
    (s) => !tokens.scopes.some((g) => g.endsWith(s)),
  );
  if (tokens.scopes.length > 0 && missing.length > 0) {
    throw new SignInError(
      `The sign-in left out access Ambit needs: ${missing.join(", ")}`,
      "scope",
    );
  }
  const names = secretNames("google", tokens.email);
  await secrets.set(names.refreshToken, tokens.refreshToken);
  await secrets.set(names.clientSecret, client.clientSecret);
  return store.connect(scope, "google", tokens.email, {
    clientId: client.clientId,
    ...(endpoints === GOOGLE_ENDPOINTS ? {} : { endpoints }),
  });
}

function endpointsOf(connection: Connection): GoogleEndpoints {
  const saved = connection.settings.endpoints as
    | Partial<GoogleEndpoints>
    | undefined;
  return { ...GOOGLE_ENDPOINTS, ...saved };
}

/** Sync one connected account. A refused sign-in marks it needing to connect again. */
export async function syncConnection(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  connection: Connection,
  options: SyncOptions & {
    endpoints?: GoogleEndpoints;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<SyncReport> {
  const endpoints = options.endpoints ?? endpointsOf(connection);
  const names = secretNames("google", connection.account);
  // One after the other: the keychain may ask about each.
  const refreshToken = await secrets.get(names.refreshToken);
  const clientSecret = await secrets.get(names.clientSecret);
  const clientId = connection.settings.clientId;
  if (!refreshToken || !clientSecret || typeof clientId !== "string") {
    await store.updateConnection(scope, connection.id, {
      status: "error",
      lastError: "Sign-in missing: connect again",
    });
    throw new SignInError(
      `No sign-in saved for ${connection.account}: run \`ambit connect google\` again`,
      "missing",
    );
  }
  const api = googleApi({
    client: { clientId, clientSecret },
    refreshToken,
    endpoints,
    onRefreshToken: (token) => secrets.set(names.refreshToken, token),
    ...(options.now ? { now: options.now } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
  try {
    return await syncGoogle(api, store, scope, connection, endpoints, options);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const signedOut = e instanceof SignInError && e.code === "invalid_grant";
    await store.updateConnection(scope, connection.id, {
      lastError: signedOut
        ? "Google sign-in expired or was revoked: connect again"
        : message,
      ...(signedOut ? { status: "error" as const } : {}),
    });
    throw e;
  }
}

/** Stop syncing, forget the sign-in, and with `forget` drop what the account brought in. */
export async function disconnectGoogle(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  connection: Connection,
  options: { forget?: boolean } = {},
): Promise<{ forgotten: number }> {
  const names = secretNames("google", connection.account);
  // One after the other: the keychain may ask about each.
  const refreshToken = await secrets.get(names.refreshToken);
  const clientSecret = await secrets.get(names.clientSecret);
  const clientId = connection.settings.clientId;
  if (refreshToken && clientSecret && typeof clientId === "string") {
    await revokeToken(
      refreshToken,
      { clientId, clientSecret },
      endpointsOf(connection),
    );
  }
  await secrets.delete(names.refreshToken);
  await secrets.delete(names.clientSecret);
  return store.disconnect(scope, connection.id, options);
}
