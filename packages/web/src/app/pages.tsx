import { shownName } from "@ambit/core";
import type { FactAction, PersonView } from "@ambit/store";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useState } from "react";
import { api, type Merge, type ToReview } from "./client";

const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });
const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const kindLabel = (kind: string) =>
  `${kind[0]?.toUpperCase()}${kind.slice(1).replace("_", " ")}`;

function Heading({ children }: { children: ReactNode }) {
  return (
    <h1 className="mb-6 text-2xl font-semibold tracking-tight">{children}</h1>
  );
}

/** A box on a page. With a title, the title is shown as its heading and names it for screen readers. */
function Card({
  children,
  label,
  title,
}: {
  children: ReactNode;
  label?: string;
  title?: string;
}) {
  return (
    <section
      aria-label={title ?? label}
      className="mb-4 rounded-lg border border-stone-200 bg-white p-5"
    >
      {title ? (
        <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-stone-500">
          {title}
        </h2>
      ) : null}
      {children}
    </section>
  );
}

function Loading({ error, what }: { error: Error | null; what: string }) {
  if (error)
    return (
      <p role="alert" className="text-red-700">
        {error.message}
      </p>
    );
  return <p className="text-stone-500">Loading {what}…</p>;
}

const button =
  "rounded-md border border-stone-300 bg-white px-2.5 py-1 text-sm hover:bg-stone-100 disabled:opacity-50";
const quiet = "text-sm text-stone-500";

/** Every query that a change to the network can affect. */
function useRefresh() {
  const client = useQueryClient();
  return () => client.invalidateQueries();
}

// People

export function PeoplePage() {
  const [query, setQuery] = useState("");
  const people = useQuery({
    queryKey: ["people", query],
    queryFn: () => api.people(query),
  });
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const save = useMutation({
    mutationFn: () => api.exportCsv([...chosen]),
    onSuccess: ({ csv }) => {
      // Excel reads a CSV as UTF-8 only with a byte order mark.
      const url = URL.createObjectURL(
        new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "ambit-contacts.csv";
      link.click();
      URL.revokeObjectURL(url);
      setChosen(new Set());
    },
  });
  const shown = people.data ?? [];
  const allShown = shown.length > 0 && shown.every((p) => chosen.has(p.id));
  const choose = (ids: string[], on: boolean) =>
    setChosen((before) => {
      const next = new Set(before);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  return (
    <>
      <Heading>People</Heading>
      <input
        type="search"
        aria-label="Search people"
        placeholder="Search by name, email, phone, company or LinkedIn profile"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="mb-6 w-full rounded-md border border-stone-300 bg-white px-3 py-2"
      />
      {!people.data ? (
        <Loading error={people.error} what="people" />
      ) : people.data.length === 0 ? (
        <p className={quiet}>
          {query
            ? `Nobody matches "${query}".`
            : "Nobody yet. Start with: ambit import <file>"}
        </p>
      ) : (
        <>
          <div className="mb-2 flex min-h-8 items-center gap-3 px-4 text-sm">
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={allShown}
                onChange={(e) =>
                  choose(
                    shown.map((p) => p.id),
                    e.target.checked,
                  )
                }
              />
              Select all shown
            </label>
            {chosen.size > 0 ? (
              <button
                type="button"
                className={button}
                disabled={save.isPending}
                onClick={() => save.mutate()}
              >
                Export {chosen.size} as CSV
              </button>
            ) : null}
            {save.error ? (
              <span role="alert" className="text-red-700">
                {save.error.message}
              </span>
            ) : null}
          </div>
          <ul
            aria-label="People"
            className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white"
          >
            {people.data.map((p) => (
              <li key={p.id} className="flex items-center hover:bg-stone-50">
                <input
                  type="checkbox"
                  aria-label={`Select ${p.name ?? p.email ?? "(no name)"}`}
                  className="ml-4"
                  checked={chosen.has(p.id)}
                  onChange={(e) => choose([p.id], e.target.checked)}
                />
                <Link
                  to="/people/$id"
                  params={{ id: p.id }}
                  className="block flex-1 px-3 py-3"
                >
                  <span className="font-medium">
                    <Name name={p.name} email={p.email} />
                  </span>
                  {p.headline ? (
                    <span className="text-stone-600"> · {p.headline}</span>
                  ) : null}
                  {p.email ? <span className={quiet}> · {p.email}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

// One person

/** When a fact was so, and a link to the page it came from. */
function Origin({
  asOf,
  source,
}: {
  asOf: string | null;
  source: { kind: string; ref: string | null };
}) {
  const page =
    source.kind === "research" && /^https?:/.test(source.ref ?? "")
      ? source.ref
      : null;
  if (!asOf && !page) return null;
  return (
    <span className={`${quiet} ml-2`}>
      {asOf}
      {asOf && page ? ", " : ""}
      {page ? (
        <a
          href={page}
          target="_blank"
          rel="noreferrer"
          className="underline hover:text-stone-900"
        >
          {new URL(page).hostname.replace(/^www\./, "")}
        </a>
      ) : null}
    </span>
  );
}

/** Who else you know that knows them, and how Ambit can tell. */
function Mutual({ id }: { id: string }) {
  const refresh = useRefresh();
  const mutual = useQuery({
    queryKey: ["mutual", id],
    queryFn: () => api.mutual(id),
  });
  const unlink = useMutation({ mutationFn: api.unlink, onSuccess: refresh });
  if (!mutual.data)
    return <Loading error={mutual.error} what="who knows them" />;
  if (mutual.data.length === 0)
    return <p className={quiet}>Nobody else you know, that Ambit can tell.</p>;
  return (
    <ul aria-label="Mutual contacts" className="space-y-2">
      {mutual.data.map((m) => (
        <li key={m.person.id} className="flex items-start gap-3">
          <span className="flex-1">
            <Link
              to="/people/$id"
              params={{ id: m.person.id }}
              className="font-medium hover:underline"
            >
              <Name name={m.person.name} email={m.person.email} />
            </Link>
            <span className={quiet}>: {m.why}</span>
          </span>
          {m.link ? (
            <button
              type="button"
              className={button}
              aria-label={`They don't know ${m.person.name ?? "each other"}`}
              title="Take back that they know each other"
              onClick={() => m.link && unlink.mutate(m.link.linkId)}
            >
              ✕
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Their own pages, which a refresh reads again. */
function Pages({ person }: { person: PersonView }) {
  const refresh = useRefresh();
  const remove = useMutation({
    mutationFn: api.removePage,
    onSuccess: refresh,
  });
  if (person.pages.length === 0) return null;
  return (
    <ul aria-label="Pages" className="mt-3 space-y-1 text-sm">
      {person.pages.map((page) => (
        <li key={page.id} className="flex items-center gap-3">
          <a
            href={page.url}
            target="_blank"
            rel="noreferrer"
            className="flex-1 break-all underline"
          >
            {page.url.replace(/^https?:\/\/(www\.)?|\/$/g, "")}
          </a>
          <button
            type="button"
            className={button}
            aria-label={`Not their page: ${page.url}`}
            title="Stop checking this page"
            onClick={() => remove.mutate(page.id)}
          >
            ✕
          </button>
        </li>
      ))}
    </ul>
  );
}

function Facts({ person }: { person: PersonView }) {
  const refresh = useRefresh();
  const act = useMutation({
    mutationFn: ({
      id,
      action,
    }: {
      id: string;
      action: "confirm" | "remove";
    }) => api.fact(id, action),
    onSuccess: refresh,
  });
  if (person.facts.length === 0)
    return <p className={quiet}>Nothing known yet.</p>;
  return (
    <ul aria-label="Facts" className="space-y-2">
      {person.facts.map((f) => (
        <li key={f.id} className="flex items-start gap-3">
          <div className="flex-1">
            <span className="text-stone-500">{kindLabel(f.kind)}: </span>
            <span className="whitespace-pre-line">{f.value}</span>
            <Origin asOf={f.asOf} source={f.source} />
            {f.status !== "confirmed" ? (
              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">
                {f.status}
              </span>
            ) : null}
          </div>
          {f.status !== "confirmed" ? (
            <button
              type="button"
              className={button}
              aria-label={`Confirm ${f.kind.replace("_", " ")}: ${f.value}`}
              onClick={() => act.mutate({ id: f.id, action: "confirm" })}
            >
              Confirm
            </button>
          ) : null}
          <button
            type="button"
            className={button}
            aria-label={`Remove ${f.kind.replace("_", " ")}: ${f.value}`}
            title="Remove. It will not come back from an import or a conversation."
            onClick={() => act.mutate({ id: f.id, action: "remove" })}
          >
            ✕
          </button>
        </li>
      ))}
    </ul>
  );
}

function Tags({ person }: { person: PersonView }) {
  const refresh = useRefresh();
  const [tag, setTag] = useState("");
  const add = useMutation({
    mutationFn: (name: string) => api.tag(person.id, name),
    onSuccess: () => {
      setTag("");
      return refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (name: string) => api.untag(person.id, name),
    onSuccess: refresh,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (tag.trim()) add.mutate(tag);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {person.tags.map((t) => (
        <span
          key={t}
          className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-0.5 text-sm"
        >
          {t}
          <button
            type="button"
            aria-label={`Remove tag ${t}`}
            className="text-stone-500"
            onClick={() => remove.mutate(t)}
          >
            ✕
          </button>
        </span>
      ))}
      <form onSubmit={submit} className="flex gap-1">
        <input
          aria-label="New tag"
          placeholder="Add a tag"
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          className="w-32 rounded-md border border-stone-300 px-2 py-0.5 text-sm"
        />
        <button type="submit" className={button}>
          Add
        </button>
      </form>
    </div>
  );
}

function Relationship({ person }: { person: PersonView }) {
  const refresh = useRefresh();
  const r = person.relationship;
  const set = useMutation({
    mutationFn: (value: string | null) => api.closeness(person.id, value),
    onSuccess: refresh,
  });
  return (
    <div className="space-y-2">
      {r.score > 0 || r.pinned ? (
        <p>
          <span className="text-lg font-semibold">{r.score}/100</span>{" "}
          <span className="text-stone-600">{r.explanation}</span>
        </p>
      ) : (
        <p className={quiet}>No mail or meetings yet.</p>
      )}
      {r.nextMeeting ? (
        <p>
          Next meeting: {when(r.nextMeeting.at)}
          {r.nextMeeting.subject ? `, ${r.nextMeeting.subject}` : ""}
        </p>
      ) : null}
      {r.coolingExplanation ? (
        <p className="text-amber-800">Gone quiet: {r.coolingExplanation}</p>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        How close
        <select
          value={r.closeness ?? ""}
          onChange={(e) => set.mutate(e.target.value || null)}
          className="rounded-md border border-stone-300 px-2 py-1"
        >
          <option value="">Not said</option>
          <option value="close">Close</option>
          <option value="distant">Distant</option>
          <option value="do_not_suggest">Never suggest</option>
        </select>
      </label>
    </div>
  );
}

export function PersonPage({ id }: { id: string }) {
  const person = useQuery({
    queryKey: ["person", id],
    queryFn: () => api.person(id),
  });
  const refresh = useRefresh();
  const split = useMutation({
    mutationFn: (mergeId: string) => api.split(mergeId),
    onSuccess: refresh,
  });
  const p = person.data;
  if (!p) return <Loading error={person.error} what="this person" />;
  const by = (kind: string) =>
    p.identifiers.filter((i) => i.kind === kind).map((i) => i.raw);
  return (
    <>
      <Heading>
        <Name name={p.name} email={by("email")[0]} />
      </Heading>
      <Card label="Who">
        {p.roles.map((r) => (
          <p key={`${r.company}-${r.title}`}>
            {r.title ? `${r.title} at ${r.company}` : r.company}
          </p>
        ))}
        {[
          ["Email", by("email")],
          ["Phone", by("phone")],
          ["LinkedIn", by("linkedin")],
        ].map(([label, values]) =>
          values && values.length > 0 ? (
            <p key={String(label)}>
              <span className="text-stone-500">{label}: </span>
              {(values as string[]).join(", ")}
            </p>
          ) : null,
        )}
        <div className="mt-3">
          <Tags person={p} />
        </div>
      </Card>
      <Card title="Relationship">
        <Relationship person={p} />
      </Card>
      <Card title="What you know">
        <Facts person={p} />
        <Pages person={p} />
        {p.lastLookedUp ? (
          <p className={`${quiet} mt-3`}>
            Last looked up on the web {day(p.lastLookedUp)}.
          </p>
        ) : null}
      </Card>
      <Card title="Who else knows them">
        <Mutual id={p.id} />
      </Card>
      <Card title="Where this came from">
        <ul className="space-y-1 text-sm text-stone-600">
          {p.appearances.map((a) => (
            <li key={`${a.source}-${a.ref}`}>
              {a.source} ({a.ref})
            </li>
          ))}
        </ul>
        {p.merges.map((m) => (
          <p key={m.id} className="mt-2 flex items-center gap-3 text-sm">
            Another record was merged into this one: {reasonText(m.reason)}.
            <button
              type="button"
              className={button}
              onClick={() => split.mutate(m.id)}
            >
              Split
            </button>
          </p>
        ))}
      </Card>
    </>
  );
}

// Review

/** One person's findings, decided together. What was decided stays in place, with Undo. */
function PersonReview({ person, items }: ToReview) {
  const client = useQueryClient();
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const act = useMutation({
    mutationFn: ({ ids, action }: { ids: string[]; action: FactAction }) =>
      api.reviewFacts(ids, action),
    onSuccess: (_r, { ids, action }) => {
      if (action === "confirm") setConfirmed(ids);
      else if (action === "reopen") setConfirmed([]);
      else
        setRemoved((held) => {
          const next = new Set(held);
          for (const id of ids)
            if (action === "remove") next.add(id);
            else next.delete(id);
          return next;
        });
      // Not the review list itself: nothing may move under the pointer.
      return client.invalidateQueries({
        predicate: (q) => q.queryKey[0] !== "review",
      });
    },
  });
  const name = shownName(person.name, person.email)?.name ?? "(no name)";
  const waiting = items
    .filter((i) => !removed.has(i.factId))
    .map((i) => i.factId);
  const undo = (ids: string[], action: "reopen" | "restore", what: string) => (
    <button
      type="button"
      className={button}
      aria-label={`Undo ${what}`}
      disabled={act.isPending}
      onClick={() => act.mutate({ ids, action })}
    >
      Undo
    </button>
  );
  if (confirmed.length > 0 || waiting.length === 0) {
    const done = confirmed.length > 0;
    return (
      <li className="flex items-center gap-3 px-4 py-3 text-stone-500">
        <span className="flex-1">
          {done
            ? `Confirmed ${confirmed.length} for ${name}.`
            : `Removed everything for ${name}.`}
        </span>
        {done
          ? undo(confirmed, "reopen", `confirming ${name}`)
          : undo([...removed], "restore", `removing ${name}`)}
      </li>
    );
  }
  return (
    <li className="px-4 py-4">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <Link
            to="/people/$id"
            params={{ id: person.id }}
            className="font-medium hover:underline"
          >
            {name}
          </Link>
          <p className={quiet}>
            {[person.headline, person.email].filter(Boolean).join(" · ")}
          </p>
        </div>
        <button
          type="button"
          className={button}
          aria-label={`Confirm all for ${name}`}
          disabled={act.isPending}
          onClick={() => act.mutate({ ids: waiting, action: "confirm" })}
        >
          {waiting.length === 1 ? "Confirm" : `Confirm all ${waiting.length}`}
        </button>
        {items.length > 1 ? (
          <button
            type="button"
            className={button}
            aria-label={`Remove all for ${name}`}
            title="For when this is somebody else. None of it will be saved again."
            disabled={act.isPending}
            onClick={() => act.mutate({ ids: waiting, action: "remove" })}
          >
            Remove all
          </button>
        ) : null}
      </div>
      <ul aria-label={`Found for ${name}`} className="mt-2 space-y-2">
        {items.map((item) => {
          const what = `${item.kind.replace("_", " ")}: ${item.value}`;
          if (removed.has(item.factId))
            return (
              <li
                key={item.factId}
                className="flex items-start gap-3 text-stone-400"
              >
                <s className="flex-1">
                  {kindLabel(item.kind)}: {item.value}
                </s>
                {undo([item.factId], "restore", `removing ${what}`)}
              </li>
            );
          return (
            <li key={item.factId} className="flex items-start gap-3">
              <div className="flex-1">
                <p>
                  <span className="text-stone-500">
                    {kindLabel(item.kind)}:{" "}
                  </span>
                  <span className="whitespace-pre-line">{item.value}</span>
                  <Origin asOf={item.asOf} source={item.source} />
                </p>
                {item.quote ? (
                  <p className={quiet}>From "{item.quote}"</p>
                ) : null}
              </div>
              <button
                type="button"
                className={button}
                aria-label={`Remove ${what}`}
                disabled={act.isPending}
                onClick={() =>
                  act.mutate({ ids: [item.factId], action: "remove" })
                }
              >
                ✕
              </button>
            </li>
          );
        })}
      </ul>
      {act.error ? (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {act.error.message}
        </p>
      ) : null}
    </li>
  );
}

export function ReviewPage() {
  // Read once a visit: coming back from a source's page must not move the list.
  const review = useQuery({
    queryKey: ["review"],
    queryFn: api.review,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  return (
    <>
      <Heading>To review</Heading>
      <p className={`${quiet} mb-6`}>
        What your AI client saved from conversations and the web, whoever you're
        closest to first. Take out what's wrong with ✕, then confirm the rest.
        What you remove won't be saved again.
      </p>
      {!review.data ? (
        <Loading error={review.error} what="what to review" />
      ) : review.data.length === 0 ? (
        <p className={quiet}>Nothing to review.</p>
      ) : (
        <ul
          aria-label="To review"
          className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white"
        >
          {review.data.map((r) => (
            <PersonReview key={r.person.id} {...r} />
          ))}
        </ul>
      )}
    </>
  );
}

// Meetings and merges

export function MeetingsPage() {
  const meetings = useQuery({ queryKey: ["meetings"], queryFn: api.meetings });
  return (
    <>
      <Heading>Meetings, next two weeks</Heading>
      {!meetings.data ? (
        <Loading error={meetings.error} what="meetings" />
      ) : meetings.data.length === 0 ? (
        <p className={quiet}>
          No meetings with anyone else. Connect a calendar with: ambit connect
          google
        </p>
      ) : (
        meetings.data.map((m) => (
          <Card key={`${m.sourceId}-${m.id}`} label={m.subject ?? "Meeting"}>
            <p className="font-medium">{m.subject ?? "(no title)"}</p>
            <p className={quiet}>{when(m.at)}</p>
            <p className="mt-2">
              {m.people.map((p, i) => (
                <span key={p.id}>
                  {i > 0 ? ", " : ""}
                  <Link
                    to="/people/$id"
                    params={{ id: p.id }}
                    className="hover:underline"
                  >
                    <Name
                      name={p.name}
                      email={p.email}
                      fallback={p.email ?? "(no name)"}
                    />
                  </Link>
                </span>
              ))}
            </p>
          </Card>
        ))
      )}
    </>
  );
}

function reasonText(reason: Merge["reason"]): string {
  switch (reason.by) {
    case "email":
      return `same email (${reason.value})`;
    case "linkedin":
      return `same LinkedIn profile (${reason.value})`;
    case "name_and_company":
      return reason.fromAddress
        ? `the name ${reason.fromAddress} spells, at the same company (${reason.company})`
        : `same name at the same company (${reason.company})`;
    case "name_and_phone":
      return `same name and phone (${reason.phone})`;
    default:
      return "merged by hand";
  }
}

export function MergesPage() {
  const merges = useQuery({ queryKey: ["merges"], queryFn: api.merges });
  const refresh = useRefresh();
  const split = useMutation({
    mutationFn: (id: string) => api.split(id),
    onSuccess: refresh,
  });
  return (
    <>
      <Heading>Merges</Heading>
      {!merges.data ? (
        <Loading error={merges.error} what="merges" />
      ) : merges.data.length === 0 ? (
        <p className={quiet}>No merges.</p>
      ) : (
        <ul
          aria-label="Merges"
          className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white"
        >
          {merges.data.map((m) => (
            <li key={m.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex-1">
                {m.merged ?? "(no name)"} into{" "}
                <Link
                  to="/people/$id"
                  params={{ id: m.kept.id }}
                  className="font-medium hover:underline"
                >
                  {m.kept.name ?? "(no name)"}
                </Link>
                <span className={quiet}>
                  : {reasonText(m.reason)}, {day(m.createdAt)}
                </span>
              </span>
              <button
                type="button"
                className={button}
                onClick={() => split.mutate(m.id)}
              >
                Split
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** A person's name; one guessed from their address is marked, and goes once a real name arrives. */
function Name({
  name,
  email,
  fallback = "(no name)",
}: {
  name: string | null;
  email: string | null | undefined;
  fallback?: string;
}) {
  const shown = shownName(name, email);
  if (!shown) return <>{fallback}</>;
  if (!shown.guessed) return <>{shown.name}</>;
  return (
    <>
      {shown.name}{" "}
      <span className="text-sm font-normal text-stone-500">
        (guessed from address)
      </span>
    </>
  );
}
