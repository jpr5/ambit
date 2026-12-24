/**
 * The local view's API, for the page `ambit open` serves. It answers only this computer, only
 * through the address it was opened at, and only with the launch's token: other web pages open in
 * the same browser can neither read the network nor change it.
 */
import type { Scope } from "@ambit/core";
import {
  type AmbitStore,
  type Closeness,
  type FactAction,
  toCsv,
} from "@ambit/store";
import { Hono } from "hono";

export type ApiOptions = {
  store: AmbitStore;
  scope: Scope;
  /** Secret for this launch; the page gets it in the address's fragment and sends it on every call. */
  token: string;
  /** Host headers accepted, such as 127.0.0.1:4321. Anything else is refused (DNS rebinding). */
  hosts: () => string[];
};

const CLOSENESS = new Set(["close", "distant", "do_not_suggest"]);

export function createApi({ store, scope, token, hosts }: ApiOptions) {
  const api = new Hono().basePath("/api");

  api.use("*", async (c, next) => {
    if (!hosts().includes(c.req.header("host") ?? ""))
      return c.json({ error: "Wrong address" }, 403);
    if (c.req.header("x-ambit-token") !== token)
      return c.json({ error: "Open Ambit with ambit open" }, 401);
    if (
      c.req.method !== "GET" &&
      !c.req.header("content-type")?.startsWith("application/json")
    ) {
      return c.json({ error: "Send JSON" }, 415);
    }
    c.header("cache-control", "no-store");
    await next();
  });

  api.get("/summary", async (c) => {
    const [stats, review, merges, meetings] = await Promise.all([
      store.stats(scope),
      store.factsToReview(scope, 5000),
      store.listMerges(scope),
      store.upcomingMeetings(scope, { days: 7 }),
    ]);
    return c.json({
      ...stats,
      toReview: review.length,
      merges: merges.length,
      meetings: meetings.length,
    });
  });

  api.get("/people", async (c) =>
    c.json(await store.searchPeople(scope, c.req.query("q") ?? "", 200)),
  );

  api.get("/people/:id", async (c) => {
    const person = await store.getPerson(scope, c.req.param("id"));
    return person ? c.json(person) : c.json({ error: "No such person" }, 404);
  });

  api.get("/people/:id/mutual", async (c) =>
    c.json(await store.mutualContacts(scope, c.req.param("id"), 10)),
  );

  api.post("/links/:id/remove", async (c) =>
    (await store.unlinkPeople(scope, c.req.param("id")))
      ? c.json({ ok: true })
      : c.json({ error: "No such link" }, 404),
  );

  api.post("/pages/:id/remove", async (c) =>
    (await store.removePage(scope, c.req.param("id")))
      ? c.json({ ok: true })
      : c.json({ error: "No such page" }, 404),
  );

  api.post("/export", async (c) => {
    const { ids } = await c.req.json<{ ids?: unknown }>();
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      !ids.every((id) => typeof id === "string")
    )
      return c.json({ error: "Choose who to export" }, 400);
    return c.json({ csv: toCsv(await store.peopleById(scope, ids)) });
  });

  api.post("/people/:id/tags", async (c) => {
    const { tag } = await c.req.json<{ tag?: unknown }>();
    if (typeof tag !== "string" || tag.trim() === "")
      return c.json({ error: "A tag needs a name" }, 400);
    return c.json(await store.tag(scope, c.req.param("id"), tag));
  });

  api.post("/people/:id/untag", async (c) => {
    const { tag } = await c.req.json<{ tag?: unknown }>();
    if (typeof tag !== "string") return c.json({ error: "Name the tag" }, 400);
    return c.json({
      removed: await store.untag(scope, c.req.param("id"), tag),
    });
  });

  api.post("/people/:id/closeness", async (c) => {
    const { closeness } = await c.req.json<{ closeness?: unknown }>();
    if (closeness !== null && !CLOSENESS.has(String(closeness))) {
      return c.json(
        { error: "closeness is close, distant, do_not_suggest or null" },
        400,
      );
    }
    await store.setCloseness(
      scope,
      c.req.param("id"),
      closeness as Closeness | null,
    );
    return c.json({ closeness });
  });

  // Decides nothing: the person goes to the end of the review.
  api.post("/people/:id/review-later", async (c) => {
    const { later } = await c.req.json<{ later?: unknown }>();
    if (typeof later !== "boolean")
      return c.json({ error: "later is true or false" }, 400);
    return (await store.reviewLater(scope, c.req.param("id"), later))
      ? c.json({ later })
      : c.json({ error: "No such person" }, 404);
  });

  api.get("/review", async (c) => c.json(await store.peopleToReview(scope)));

  // Several facts at once: everything found about one person.
  api.post("/review/:action", async (c) => {
    const action = c.req.param("action");
    const { ids } = await c.req.json<{ ids?: unknown }>();
    if (!["confirm", "remove", "restore", "reopen"].includes(action))
      return c.json({ error: "No such action" }, 404);
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      !ids.every((id) => typeof id === "string")
    )
      return c.json({ error: "Say which facts" }, 400);
    return c.json({
      done: await store.reviewFacts(scope, ids, action as FactAction),
    });
  });

  for (const action of ["confirm", "remove", "restore"] as const) {
    api.post(`/facts/:id/${action}`, async (c) => {
      const id = c.req.param("id");
      const done =
        action === "confirm"
          ? await store.confirmFact(scope, id)
          : action === "remove"
            ? await store.removeFact(scope, id)
            : await store.restoreFact(scope, id);
      return done
        ? c.json({ ok: true })
        : c.json({ error: `No fact to ${action}` }, 404);
    });
  }

  api.get("/merges", async (c) => c.json(await store.listMerges(scope)));

  api.post("/merges/:id/split", async (c) => {
    await store.split(scope, c.req.param("id"));
    return c.json({ ok: true });
  });

  api.get("/meetings", async (c) =>
    c.json(await store.upcomingMeetings(scope, { days: 14 })),
  );

  api.onError((e, c) =>
    c.json({ error: e instanceof Error ? e.message : String(e) }, 400),
  );
  api.notFound((c) => c.json({ error: "Not found" }, 404));
  return api;
}
