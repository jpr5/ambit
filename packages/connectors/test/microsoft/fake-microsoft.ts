/**
 * A local stand-in for Microsoft's sign-in and Graph, answering in the shapes Microsoft documents
 * and refusing what Microsoft refuses: a public client sending a secret, a code without its PKCE
 * verifier, a redirect that is not localhost, a body or preview asked of Mail.ReadBasic, a delta
 * filter other than receivedDateTime, an expired token.
 */
import type { MicrosoftEndpoints } from "../../src";

export type FakeMail = {
  id: string;
  folder: "sentitems" | "inbox";
  at: number;
  from: string;
  fromName?: string;
  to?: string[];
  cc?: string[];
  subject?: string;
};

export type FakeEvent = {
  id: string;
  subject?: string;
  start: string; // UTC, as Graph writes it with Prefer: outlook.timezone="UTC"
  isAllDay?: boolean;
  isCancelled?: boolean;
  myResponse?: string;
  organizer?: { address: string; name?: string };
  attendees?: {
    address: string;
    name?: string;
    response?: string;
    type?: string;
  }[];
};

const NO_BODY = ["body", "bodypreview", "uniquebody", "attachments"];

async function sha256(s: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
  );
  let binary = "";
  for (const b of digest) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function fakeMicrosoft(
  options: { account?: string; clientId?: string } = {},
) {
  const account = options.account ?? "me@example.com";
  const clientId = options.clientId ?? "entra-app";
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const refreshTokens = new Set<string>();
  const accessTokens = new Set<string>();
  const mail: (FakeMail & { seq: number })[] = [];
  const events: FakeEvent[] = [];
  let seq = 0;
  let counter = 0;
  let expiredDelta = false;
  const requests: {
    path: string;
    params: URLSearchParams;
    headers: Headers;
  }[] = [];
  let base = "";

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const graphError = (status: number, code: string, message: string) =>
    json({ error: { code, message } }, status);
  const recipient = (address: string, name?: string) => ({
    emailAddress: { address, name: name ?? address },
  });
  const toGraph = (m: FakeMail) => ({
    id: m.id,
    receivedDateTime: new Date(m.at).toISOString(),
    sentDateTime: new Date(m.at).toISOString(),
    from: recipient(m.from, m.fromName),
    toRecipients: (m.to ?? []).map((a) => recipient(a)),
    ccRecipients: (m.cc ?? []).map((a) => recipient(a)),
    subject: m.subject ?? "",
    isDraft: false,
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request): Promise<Response> => {
      const url = new URL(request.url);
      const path = url.pathname;
      requests.push({
        path,
        params: url.searchParams,
        headers: request.headers,
      });

      if (path === "/common/oauth2/v2.0/authorize") {
        const p = url.searchParams;
        const redirect = p.get("redirect_uri") ?? "";
        if (p.get("client_id") !== clientId)
          return new Response("AADSTS700016: application not found", {
            status: 400,
          });
        if (!/^http:\/\/localhost:\d+\/$/.test(redirect)) {
          return new Response("AADSTS50011: redirect URI does not match", {
            status: 400,
          });
        }
        if (p.get("code_challenge_method") !== "S256")
          return new Response("PKCE required", { status: 400 });
        // The browser follows this to localhost, which reaches the loopback server on 127.0.0.1.
        const back = new URL(redirect);
        const code = `code-${++counter}`;
        codes.set(code, { challenge: p.get("code_challenge") ?? "", redirect });
        back.searchParams.set("code", code);
        back.searchParams.set("state", p.get("state") ?? "");
        return Response.redirect(back.toString(), 302);
      }

      if (path === "/common/oauth2/v2.0/token" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        if (form.has("client_secret")) {
          return json(
            {
              error: "invalid_request",
              error_description:
                "AADSTS700025: Client is public so neither 'client_assertion' nor 'client_secret' should be presented.",
            },
            401,
          );
        }
        if (form.get("client_id") !== clientId)
          return json({ error: "unauthorized_client" }, 400);
        const access = `ms-access-${++counter}`;
        const refresh = `ms-refresh-${++counter}`;
        const scope =
          "Mail.ReadBasic Calendars.Read User.Read profile openid email";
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
                error_description:
                  "AADSTS501481: The Code_Verifier does not match.",
              },
              400,
            );
          }
        } else if (form.get("grant_type") === "refresh_token") {
          const old = form.get("refresh_token") ?? "";
          if (!refreshTokens.has(old)) {
            return json(
              {
                error: "invalid_grant",
                error_description:
                  "AADSTS700082: The refresh token has expired.",
              },
              400,
            );
          }
          // Microsoft rolls refresh tokens: the new one replaces the old.
          refreshTokens.delete(old);
        } else return json({ error: "unsupported_grant_type" }, 400);
        refreshTokens.add(refresh);
        accessTokens.add(access);
        return json({
          token_type: "Bearer",
          scope,
          expires_in: 3599,
          access_token: access,
          refresh_token: refresh,
        });
      }

      if (!path.startsWith("/v1.0/"))
        return graphError(404, "ResourceNotFound", `No route ${path}`);
      const bearer =
        request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      if (!accessTokens.has(bearer))
        return graphError(
          401,
          "InvalidAuthenticationToken",
          "Access token has expired.",
        );
      const select = (url.searchParams.get("$select") ?? "")
        .toLowerCase()
        .split(",");
      if (select.some((f) => NO_BODY.includes(f)))
        return graphError(403, "ErrorAccessDenied", "Access is denied.");

      if (path === "/v1.0/me")
        return json({
          mail: account,
          userPrincipalName: account.replace("@", "_upn@"),
        });

      const list = path.match(
        /^\/v1\.0\/me\/mailFolders\/(sentitems|inbox)\/messages$/,
      );
      if (list) {
        const folder = list[1];
        const skip = Number(url.searchParams.get("$skiptoken") ?? 0);
        const top = Number(url.searchParams.get("$top") ?? 10);
        const ge =
          Date.parse(
            (url.searchParams.get("$filter") ?? "").replace(
              /^receivedDateTime ge /,
              "",
            ),
          ) || 0;
        const all = mail
          .filter((m) => m.folder === folder && m.at >= ge)
          .sort((a, b) => b.at - a.at);
        const page = all.slice(skip, skip + top);
        const next = new URL(url);
        next.searchParams.set("$skiptoken", String(skip + top));
        return json({
          value: page.map(toGraph),
          ...(skip + top < all.length
            ? { "@odata.nextLink": next.toString() }
            : {}),
        });
      }

      const delta = path.match(
        /^\/v1\.0\/me\/mailFolders\/(sentitems|inbox)\/messages\/delta$/,
      );
      if (delta) {
        const folder = delta[1];
        const token = url.searchParams.get("$deltatoken");
        if (token && expiredDelta)
          return graphError(
            410,
            "SyncStateNotFound",
            "The sync state generation is not found.",
          );
        const filter = url.searchParams.get("$filter");
        if (!token && filter && !/^receivedDateTime (ge|gt) /.test(filter)) {
          return graphError(
            400,
            "ErrorInvalidUrlQueryFilter",
            "The query filter is not supported.",
          );
        }
        const after = token ? Number(token) : -1;
        const ge = token
          ? 0
          : Date.parse(
              (filter ?? "").replace(/^receivedDateTime (ge|gt) /, ""),
            ) || 0;
        const changes = mail.filter(
          (m) => m.folder === folder && m.seq > after && m.at >= ge,
        );
        const link = new URL(url.toString().split("?")[0] ?? "");
        link.searchParams.set("$deltatoken", String(seq));
        return json({
          value: changes.map(toGraph),
          "@odata.deltaLink": link.toString(),
        });
      }

      if (path === "/v1.0/me/calendarView") {
        const p = url.searchParams;
        if (!p.get("startDateTime") || !p.get("endDateTime")) {
          return graphError(
            400,
            "ErrorInvalidParameter",
            "startDateTime and endDateTime are required.",
          );
        }
        const utc = (request.headers.get("prefer") ?? "").includes(
          'outlook.timezone="UTC"',
        );
        const from = Date.parse(p.get("startDateTime") ?? "");
        const to = Date.parse(p.get("endDateTime") ?? "");
        const startOf = (e: FakeEvent) => Date.parse(`${e.start}Z`);
        const value = events
          .filter((e) => startOf(e) >= from && startOf(e) < to)
          .sort((a, b) => startOf(a) - startOf(b))
          .map((e) => ({
            id: e.id,
            subject: e.subject ?? "",
            // Without the Prefer header Graph answers in the calendar's own zone; pretend it is Pacific.
            start: utc
              ? { dateTime: `${e.start}.0000000`, timeZone: "UTC" }
              : { dateTime: e.start, timeZone: "Pacific Standard Time" },
            isAllDay: e.isAllDay ?? false,
            isCancelled: e.isCancelled ?? false,
            responseStatus: { response: e.myResponse ?? "accepted" },
            organizer: e.organizer
              ? recipient(e.organizer.address, e.organizer.name)
              : recipient(account),
            attendees: (e.attendees ?? []).map((a) => ({
              ...recipient(a.address, a.name),
              type: a.type ?? "required",
              status: { response: a.response ?? "none" },
            })),
          }));
        const skip = Number(p.get("$skiptoken") ?? 0);
        const top = Number(p.get("$top") ?? 10);
        const next = new URL(url);
        next.searchParams.set("$skiptoken", String(skip + top));
        return json({
          value: value.slice(skip, skip + top),
          ...(skip + top < value.length
            ? { "@odata.nextLink": next.toString() }
            : {}),
        });
      }

      return graphError(404, "ResourceNotFound", `No route ${path}`);
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  const endpoints: MicrosoftEndpoints = {
    authorize: `${base}/common/oauth2/v2.0/authorize`,
    token: `${base}/common/oauth2/v2.0/token`,
    graph: `${base}/v1.0`,
  };

  return {
    endpoints,
    client: { clientId },
    requests,
    addMail(m: FakeMail) {
      mail.push({ ...m, seq: ++seq });
    },
    addEvent(e: FakeEvent) {
      events.push(e);
    },
    expireDelta() {
      expiredDelta = true;
    },
    expireAccessTokens() {
      accessTokens.clear();
    },
    revokeAll() {
      refreshTokens.clear();
      accessTokens.clear();
    },
    stop() {
      server.stop(true);
    },
  };
}
