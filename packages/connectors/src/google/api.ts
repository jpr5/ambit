/** Google's APIs, with a token that renews itself from the refresh token in the keychain. */
import { type Api, authorizedApi, renewingToken } from "../http";
import {
  type GoogleEndpoints,
  type OAuthClient,
  refreshAccessToken,
} from "./oauth";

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

export function googleApi(options: ApiOptions): Api {
  const now = options.now ?? Date.now;
  return authorizedApi({
    service: "Google",
    token: renewingToken({
      refreshToken: options.refreshToken,
      refresh: (token) =>
        refreshAccessToken(options.client, token, {
          endpoints: options.endpoints,
          now,
        }),
      ...(options.onRefreshToken
        ? { onRefreshToken: options.onRefreshToken }
        : {}),
      now,
    }),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
  });
}
