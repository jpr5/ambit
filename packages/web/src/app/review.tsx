/**
 * Reviewing what was found about one person, the same on the local view's page and inside a chat:
 * where a decision is saved is up to whoever shows it.
 */
import { shownName } from "@ambit/core";
import type { FactAction, PersonSummary, ReviewItem } from "@ambit/store";
import { type ReactNode, useState } from "react";

export type ToReview = { person: PersonSummary; items: ReviewItem[] };

export const kindLabel = (kind: string) =>
  `${kind[0]?.toUpperCase()}${kind.slice(1).replace("_", " ")}`;
export const button =
  "rounded-md border border-stone-300 bg-white px-2.5 py-1 text-sm hover:bg-stone-100 disabled:opacity-50";
export const quiet = "text-sm text-stone-500";

/** When a fact was so, and a link to the page it came from. */
export function Origin({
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

/** One person's findings, decided together. What was decided stays in place, with Undo. */
export function PersonReview({
  person,
  items,
  title,
  decide,
  putOff,
}: ToReview & {
  /** Their name, as a link where there is a page to go to. */
  title: ReactNode;
  /** Saves a decision; throws when it was not saved. */
  decide: (ids: string[], action: FactAction) => Promise<void>;
  /** Moves the person to the end of the review, or back; throws when it was not saved. */
  putOff: (later: boolean) => Promise<void>;
}) {
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [later, setLater] = useState(false);
  const [saving, setSaving] = useState<FactAction | "later" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async (
    what: FactAction | "later",
    work: () => Promise<void>,
  ) => {
    setSaving(what);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(
        `Not saved: ${e instanceof Error ? e.message : String(e)}. Try again.`,
      );
    } finally {
      setSaving(null);
    }
  };
  const act = (ids: string[], action: FactAction) =>
    save(action, async () => {
      await decide(ids, action);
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
    });
  const wait = (value: boolean) =>
    save("later", async () => {
      await putOff(value);
      setLater(value);
    });
  const failed = error ? (
    <p role="alert" className="mt-2 text-sm text-red-700">
      {error}
    </p>
  ) : null;
  const name = shownName(person.name, person.email)?.name ?? "(no name)";
  const waiting = items
    .filter((i) => !removed.has(i.factId))
    .map((i) => i.factId);
  const undo = (ids: string[], action: "reopen" | "restore", what: string) => (
    <button
      type="button"
      className={button}
      aria-label={`Undo ${what}`}
      disabled={saving !== null}
      onClick={() => act(ids, action)}
    >
      Undo
    </button>
  );
  if (later)
    return (
      <li className="flex items-center gap-3 px-4 py-3 text-stone-500">
        <span className="flex-1">
          Not now: {name} is at the end of the list.
        </span>
        {failed}
        <button
          type="button"
          className={button}
          aria-label={`Undo not now for ${name}`}
          disabled={saving !== null}
          onClick={() => wait(false)}
        >
          Undo
        </button>
      </li>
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
        {failed}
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
          {title}
          <p className={quiet}>
            {[person.headline, person.email].filter(Boolean).join(" · ")}
          </p>
        </div>
        <button
          type="button"
          className={button}
          aria-label={`Confirm all for ${name}`}
          disabled={saving !== null}
          onClick={() => act(waiting, "confirm")}
        >
          {saving === "confirm"
            ? "Saving…"
            : waiting.length === 1
              ? "Confirm"
              : `Confirm all ${waiting.length}`}
        </button>
        {items.length > 1 ? (
          <button
            type="button"
            className={button}
            aria-label={`Remove all for ${name}`}
            title="For when this is somebody else. None of it will be saved again."
            disabled={saving !== null}
            onClick={() => act(waiting, "remove")}
          >
            Remove all
          </button>
        ) : null}
        <button
          type="button"
          className={button}
          aria-label={`Not now for ${name}`}
          title="Decides nothing: they move to the end of the list."
          disabled={saving !== null}
          onClick={() => wait(true)}
        >
          Not now
        </button>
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
                disabled={saving !== null}
                onClick={() => act([item.factId], "remove")}
              >
                ✕
              </button>
            </li>
          );
        })}
      </ul>
      {failed}
    </li>
  );
}
