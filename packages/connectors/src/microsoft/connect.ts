/** Connecting a Microsoft 365 or Outlook.com account and syncing it, with tokens in the keychain. */
import type { Scope } from "@ambit/core";
import type { AmbitStore, Connection } from "@ambit/store";
import type { SyncOptions, SyncReport } from "../google/sync";
import { authorizedApi, renewingToken } from "../http";
import { SignInError } from "../loopback";
import { type Secrets, secretNames } from "../secrets";
import {
  MICROSOFT_SCOPES,
  type MicrosoftClient,
  type MicrosoftEndpoints,
  microsoftEndpoints,
  refreshMicrosoftToken,
  startMicrosoftSignIn,
} from "./oauth";
import { syncMicrosoft } from "./sync";

function endpointsOf(connection: Connection): MicrosoftEndpoints {
  const saved = connection.settings.endpoints as
    | Partial<MicrosoftEndpoints>
    | undefined;
  const tenant =
    typeof connection.settings.tenant === "string"
      ? connection.settings.tenant
      : "common";
  return { ...microsoftEndpoints(tenant), ...saved };
}

/** Sign in with the person's own app registration and record the account. */
export async function connectMicrosoft(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  client: MicrosoftClient,
  options: {
    open: (url: string) => void | Promise<void>;
    endpoints?: MicrosoftEndpoints;
    loginHint?: string;
    timeoutMs?: number;
  },
): Promise<Connection> {
  const endpoints = options.endpoints ?? microsoftEndpoints(client.tenant);
  const signIn = await startMicrosoftSignIn(client, {
    endpoints,
    ...(options.loginHint ? { loginHint: options.loginHint } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  await options.open(signIn.url);
  const tokens = await signIn.tokens;
  if (!tokens.refreshToken) {
    throw new SignInError(
      "Microsoft did not hand over a refresh token (offline_access was refused)",
      "no_refresh_token",
    );
  }
  const granted = tokens.scopes.map((s) => s.toLowerCase());
  const missing = ["Mail.ReadBasic", "Calendars.Read"].filter(
    (s) => !granted.some((g) => g.endsWith(s.toLowerCase())),
  );
  if (granted.length > 0 && missing.length > 0) {
    throw new SignInError(
      `The sign-in left out access Ambit needs: ${missing.join(", ")}`,
      "scope",
    );
  }
  const api = authorizedApi({
    service: "Microsoft Graph",
    token: async () => tokens.accessToken,
  });
  const me = await api.get<{
    mail?: string | null;
    userPrincipalName?: string;
  }>(`${endpoints.graph}/me`, {
    $select: "mail,userPrincipalName",
  });
  const account = (me.mail ?? me.userPrincipalName ?? "").toLowerCase();
  if (!account)
    throw new SignInError(
      "Microsoft did not say which account signed in",
      "no_account",
    );
  await secrets.set(
    secretNames("microsoft", account).refreshToken,
    tokens.refreshToken,
  );
  return store.connect(scope, "microsoft", account, {
    clientId: client.clientId,
    tenant: client.tenant ?? "common",
    scopes: [...MICROSOFT_SCOPES],
    ...(options.endpoints ? { endpoints: options.endpoints } : {}),
  });
}

/** Sync one connected Microsoft account. A refused sign-in marks it to connect again. */
export async function syncMicrosoftConnection(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  connection: Connection,
  options: SyncOptions & { sleep?: (ms: number) => Promise<void> } = {},
): Promise<SyncReport> {
  const endpoints = endpointsOf(connection);
  const names = secretNames("microsoft", connection.account);
  const refreshToken = await secrets.get(names.refreshToken);
  const clientId = connection.settings.clientId;
  if (!refreshToken || typeof clientId !== "string") {
    await store.updateConnection(scope, connection.id, {
      status: "error",
      lastError: "Sign-in missing: connect again",
    });
    throw new SignInError(
      `No sign-in saved for ${connection.account}: run \`ambit connect microsoft\` again`,
      "missing",
    );
  }
  const client: MicrosoftClient = {
    clientId,
    tenant: String(connection.settings.tenant ?? "common"),
  };
  const api = authorizedApi({
    service: "Microsoft Graph",
    token: renewingToken({
      refreshToken,
      refresh: (token) =>
        refreshMicrosoftToken(client, token, {
          endpoints,
          ...(options.now ? { now: options.now } : {}),
        }),
      onRefreshToken: (token) => secrets.set(names.refreshToken, token),
      ...(options.now ? { now: options.now } : {}),
    }),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
  try {
    return await syncMicrosoft(
      api,
      store,
      scope,
      connection,
      endpoints.graph,
      options,
    );
  } catch (e) {
    const signedOut = e instanceof SignInError && e.code === "invalid_grant";
    await store.updateConnection(scope, connection.id, {
      lastError: signedOut
        ? "Microsoft sign-in expired or was revoked: connect again"
        : e instanceof Error
          ? e.message
          : String(e),
      ...(signedOut ? { status: "error" as const } : {}),
    });
    throw e;
  }
}

/**
 * Stop syncing and forget the sign-in. Microsoft has no call to take back a single app's token;
 * the person can remove the app's access at myaccount.microsoft.com (Apps) or myapps.microsoft.com.
 */
export async function disconnectMicrosoft(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  connection: Connection,
  options: { forget?: boolean } = {},
): Promise<{ forgotten: number }> {
  await secrets.delete(
    secretNames("microsoft", connection.account).refreshToken,
  );
  return store.disconnect(scope, connection.id, options);
}
