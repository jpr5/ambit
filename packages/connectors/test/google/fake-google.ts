/**
 * A local stand-in for Google's sign-in, Gmail and Calendar APIs, answering in the shapes Google
 * documents and refusing what Google refuses: `q` or a full message under the metadata scope, a code
 * without its PKCE verifier, history older than Google keeps, an expired token.
 */
import type { GoogleEndpoints } from "../../src";

export type FakeMessage = {
  id: string;
  at: number;
  labels?: string[];
  headers: Record<string, string>;
};

export type FakeEvent = {
  id: string;
  status?: string;
  summary?: string;
  start: { dateTime?: string; date?: string };
  attendees?: {
    email: string;
    displayName?: string;
    self?: boolean;
    resource?: boolean;
    responseStatus?: string;
  }[];
};

const b64url = (s: string) =>
  btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function sha256(s: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
  );
  let binary = "";
  for (const b of digest) binary += String.fromCharCode(b);
  return b64url(binary);
}

export function fakeGoogle(
  options: { email?: string; clientId?: string; clientSecret?: string } = {},
) {
  const email = options.email ?? "me@example.com";
  const client = {
    id: options.clientId ?? "desktop-client",
    secret: options.clientSecret ?? "desktop-secret",
  };
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const refreshTokens = new Set<string>();
  const accessTokens = new Set<string>();
  const messages: (FakeMessage & { historyId: number })[] = [];
  const events: FakeEvent[] = [];
  let historyId = 1000;
  let oldestHistory = 0;
  let counter = 0;
  const quotaNext = new Map<string, number>();
  const failNext = new Map<string, number>();
  const requests: { method: string; path: string; params: URLSearchParams }[] =
    [];
  let denyNextSignIn = false;

  const json = (
    body: unknown,
    status = 200,
    headers: Record<string, string> = {},
  ) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const apiError = (status: number, message: string, reason: string) =>
    json(
      { error: { code: status, message, errors: [{ reason, message }] } },
      status,
    );

  // Where this server listens; set once it has a port, read by the handler for the ID token's `iss`.
  let base = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      requests.push({ method: request.method, path, params: url.searchParams });

      if (path === "/auth") {
        const p = url.searchParams;
        const redirect = p.get("redirect_uri") ?? "";
        if (
          p.get("client_id") !== client.id ||
          !redirect.startsWith("http://127.0.0.1:")
        ) {
          return new Response("invalid client or redirect", { status: 400 });
        }
        if (
          p.get("code_challenge_method") !== "S256" ||
          !p.get("code_challenge")
        ) {
          return new Response("PKCE required", { status: 400 });
        }
        const back = new URL(redirect);
        back.searchParams.set("state", p.get("state") ?? "");
        if (denyNextSignIn) {
          denyNextSignIn = false;
          back.searchParams.set("error", "access_denied");
        } else {
          const code = `code-${++counter}`;
          codes.set(code, {
            challenge: p.get("code_challenge") ?? "",
            redirect,
          });
          back.searchParams.set("code", code);
        }
        return Response.redirect(back.toString(), 302);
      }

      if (path === "/token" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        if (
          form.get("client_id") !== client.id ||
          form.get("client_secret") !== client.secret
        ) {
          return json({ error: "invalid_client" }, 401);
        }
        const access = `access-${++counter}`;
        if (form.get("grant_type") === "authorization_code") {
          const saved = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          if (!saved || saved.redirect !== form.get("redirect_uri"))
            return json({ error: "invalid_grant" }, 400);
          if (
            (await sha256(form.get("code_verifier") ?? "")) !== saved.challenge
          ) {
            return json(
              {
                error: "invalid_grant",
                error_description: "Invalid code verifier.",
              },
              400,
            );
          }
          const refresh = `refresh-${++counter}`;
          refreshTokens.add(refresh);
          accessTokens.add(access);
          // Signed as Google signs them (RS256). Ambit checks the claims, not the signature: the token
          // comes straight from the token endpoint over TLS, as OpenID Connect allows.
          const iat = Math.floor(Date.now() / 1000);
          const claims = {
            iss: base,
            aud: client.id,
            sub: "1000001",
            email,
            email_verified: true,
            iat,
            exp: iat + 3600,
          };
          const idToken = `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(JSON.stringify(claims))}.c2lnbmF0dXJl`;
          return json({
            access_token: access,
            expires_in: 3599,
            refresh_token: refresh,
            scope: `openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.metadata https://www.googleapis.com/auth/calendar.readonly`,
            token_type: "Bearer",
            id_token: idToken,
          });
        }
        if (form.get("grant_type") === "refresh_token") {
          if (!refreshTokens.has(form.get("refresh_token") ?? "")) {
            return json(
              {
                error: "invalid_grant",
                error_description: "Token has been expired or revoked.",
              },
              400,
            );
          }
          accessTokens.add(access);
          return json({
            access_token: access,
            expires_in: 3599,
            token_type: "Bearer",
          });
        }
        return json({ error: "unsupported_grant_type" }, 400);
      }

      if (path === "/revoke" && request.method === "POST") {
        const token =
          new URLSearchParams(await request.text()).get("token") ?? "";
        refreshTokens.delete(token);
        return new Response(null, { status: 200 });
      }

      // Everything below needs a live access token.
      const bearer =
        request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      if (!accessTokens.has(bearer))
        return apiError(
          401,
          "Request had invalid authentication credentials.",
          "authError",
        );
      const failures = failNext.get(path) ?? 0;
      if (failures > 0) {
        failNext.set(path, failures - 1);
        return json(
          {
            error: {
              code: 429,
              message: "Too many requests",
              status: "RESOURCE_EXHAUSTED",
            },
          },
          429,
          {
            "retry-after": "1",
          },
        );
      }

      const over = quotaNext.get(path) ?? 0;
      if (over > 0) {
        quotaNext.set(path, over - 1);
        return apiError(
          403,
          "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'",
          "rateLimitExceeded",
        );
      }

      if (path === "/gmail/v1/users/me/profile") {
        return json({
          emailAddress: email,
          messagesTotal: messages.length,
          historyId: String(historyId),
        });
      }
      if (path === "/gmail/v1/users/me/messages") {
        if (url.searchParams.has("q"))
          return apiError(
            403,
            "Metadata scope does not support 'q' parameter",
            "forbidden",
          );
        const max = Math.min(
          Number(url.searchParams.get("maxResults") ?? 100),
          500,
        );
        const start = Number(url.searchParams.get("pageToken") ?? 0);
        const labels = url.searchParams.getAll("labelIds");
        const newestFirst = messages
          .filter((m) =>
            labels.every((l) => (m.labels ?? ["INBOX"]).includes(l)),
          )
          .sort((a, b) => b.at - a.at);
        const page = newestFirst.slice(start, start + max);
        return json({
          messages: page.map((m) => ({ id: m.id, threadId: m.id })),
          ...(start + max < newestFirst.length
            ? { nextPageToken: String(start + max) }
            : {}),
          resultSizeEstimate: newestFirst.length,
        });
      }
      const one = path.match(/^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/);
      if (one) {
        if (url.searchParams.get("format") !== "metadata") {
          return apiError(
            403,
            "Metadata scope doesn't allow format FULL",
            "forbidden",
          );
        }
        const message = messages.find(
          (m) => m.id === decodeURIComponent(one[1] ?? ""),
        );
        if (!message)
          return apiError(404, "Requested entity was not found.", "notFound");
        const wanted = url.searchParams
          .getAll("metadataHeaders")
          .map((h) => h.toLowerCase());
        return json({
          id: message.id,
          threadId: message.id,
          labelIds: message.labels ?? ["INBOX"],
          historyId: String(message.historyId),
          internalDate: String(message.at),
          sizeEstimate: 1000,
          payload: {
            mimeType: "multipart/alternative",
            headers: Object.entries(message.headers)
              .filter(([name]) => wanted.includes(name.toLowerCase()))
              .map(([name, value]) => ({ name, value })),
          },
        });
      }
      if (path === "/gmail/v1/users/me/history") {
        const start = Number(url.searchParams.get("startHistoryId"));
        if (start < oldestHistory)
          return apiError(404, "Requested entity was not found.", "notFound");
        const added = messages
          .filter((m) => m.historyId > start)
          .sort((a, b) => a.historyId - b.historyId);
        return json({
          history: added.map((m) => ({
            id: String(m.historyId),
            messagesAdded: [{ message: { id: m.id, threadId: m.id } }],
          })),
          historyId: String(historyId),
        });
      }

      if (path === "/calendar/v3/calendars/primary/events") {
        const p = url.searchParams;
        if (p.get("singleEvents") !== "true")
          return apiError(
            400,
            "singleEvents is required for orderBy",
            "badRequest",
          );
        const min = Date.parse(p.get("timeMin") ?? "");
        const max = Date.parse(p.get("timeMax") ?? "");
        const startOf = (e: FakeEvent) =>
          Date.parse(e.start.dateTime ?? `${e.start.date}T00:00:00Z`);
        const inRange = events
          .filter((e) => startOf(e) >= min && startOf(e) < max)
          .sort((a, b) => startOf(a) - startOf(b));
        const size = Number(p.get("maxResults") ?? 250);
        const offset = Number(p.get("pageToken") ?? 0);
        return json({
          kind: "calendar#events",
          items: inRange.slice(offset, offset + size),
          ...(offset + size < inRange.length
            ? { nextPageToken: String(offset + size) }
            : {}),
        });
      }

      return apiError(404, `No route ${path}`, "notFound");
    },
  });

  base = `http://127.0.0.1:${server.port}`;
  const endpoints: GoogleEndpoints = {
    issuer: base,
    authorize: `${base}/auth`,
    token: `${base}/token`,
    revoke: `${base}/revoke`,
    gmail: `${base}/gmail/v1`,
    calendar: `${base}/calendar/v3`,
  };

  return {
    endpoints,
    client: { clientId: client.id, clientSecret: client.secret },
    requests,
    addMessage(message: FakeMessage) {
      messages.push({ ...message, historyId: ++historyId });
    },
    addEvent(event: FakeEvent) {
      events.push(event);
    },
    cancelEvent(id: string) {
      const event = events.find((e) => e.id === id);
      if (event) event.status = "cancelled";
    },
    /** Google drops history older than this. */
    forgetHistory() {
      oldestHistory = historyId + 1;
    },
    /** Answer the next `times` calls to `path` as Gmail does over its per-minute quota. */
    overQuota(path: string, times: number) {
      quotaNext.set(path, times);
    },
    /** Answer the next `times` calls to `path` with 429. */
    rateLimit(path: string, times = 1) {
      failNext.set(path, times);
    },
    /** Every access token stops working, as an hour passing would do. */
    expireAccessTokens() {
      accessTokens.clear();
    },
    revokeAll() {
      refreshTokens.clear();
      accessTokens.clear();
    },
    denyNextSignIn() {
      denyNextSignIn = true;
    },
    stop() {
      server.stop(true);
    },
  };
}
