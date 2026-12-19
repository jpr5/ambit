/** Sync or disconnect any connected account, whichever provider it is with. */
import type { Scope } from "@ambit/core";
import type { AmbitStore, Connection } from "@ambit/store";
import {
  disconnectGoogle,
  syncConnection as syncGoogleConnection,
} from "./google/connect";
import type { SyncOptions, SyncReport } from "./google/sync";
import {
  disconnectMicrosoft,
  syncMicrosoftConnection,
} from "./microsoft/connect";
import type { Secrets } from "./secrets";

export function syncAccount(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  connection: Connection,
  options: SyncOptions & { sleep?: (ms: number) => Promise<void> } = {},
): Promise<SyncReport> {
  switch (connection.provider) {
    case "google":
      return syncGoogleConnection(store, scope, secrets, connection, options);
    case "microsoft":
      return syncMicrosoftConnection(
        store,
        scope,
        secrets,
        connection,
        options,
      );
    default:
      throw new Error(`Ambit cannot sync ${connection.provider} accounts`);
  }
}

export function disconnectAccount(
  store: AmbitStore,
  scope: Scope,
  secrets: Secrets,
  connection: Connection,
  options: { forget?: boolean } = {},
): Promise<{ forgotten: number }> {
  return connection.provider === "microsoft"
    ? disconnectMicrosoft(store, scope, secrets, connection, options)
    : disconnectGoogle(store, scope, secrets, connection, options);
}
