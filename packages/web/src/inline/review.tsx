/**
 * What is waiting for review, inside the chat: an MCP App the AI client shows where the conversation
 * is. It reads and saves through the client, with Ambit's own tools; it opens no connection itself.
 */
import { shownName } from "@ambit/core";
import type { FactAction } from "@ambit/store";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { button, PersonReview, quiet, type ToReview } from "../app/review";
import "./inline.css";

/** Put in the page by Ambit as it hands it out: shows that a decision came from here. */
const ticket =
  document.querySelector<HTMLMetaElement>('meta[name="ambit-ticket"]')
    ?.content ?? "";
const PAGE = 8;

const app = new App({ name: "Ambit review", version: "1.0.0" });

function look(context: Partial<McpUiHostContext> | undefined) {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables)
    applyHostStyleVariables(context.styles.variables);
}

async function call(name: string, args: Record<string, unknown>) {
  const result = await app.callServerTool({
    name,
    arguments: { ...args, ticket },
  });
  if (result.isError) {
    const [first] = result.content ?? [];
    throw new Error(
      first && "text" in first ? String(first.text) : "Ambit did not answer",
    );
  }
  return result.structuredContent as Record<string, unknown>;
}

async function decide(ids: string[], action: FactAction) {
  const { done } = await call("review_decide", { fact_ids: ids, action });
  if (done !== ids.length) throw new Error("something changed meanwhile");
}

async function putOff(personId: string, later: boolean) {
  const { done } = await call("review_later", { person_id: personId, later });
  if (!done) throw new Error("that person is no longer there");
}

function Review() {
  const [people, setPeople] = useState<ToReview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const load = useCallback(() => {
    setError(null);
    setPeople(null);
    call("review_list", {}).then(
      (r) => {
        setPeople(r.people as ToReview[]);
        setShown(PAGE);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, []);
  useEffect(load, [load]);
  if (error)
    return (
      <div role="alert" className="p-4">
        <p className="text-red-700">Couldn't load the review: {error}.</p>
        <button type="button" className={`${button} mt-2`} onClick={load}>
          Try again
        </button>
      </div>
    );
  if (!people) return <p className={`${quiet} p-4`}>Loading the review…</p>;
  if (people.length === 0)
    return <p className={`${quiet} p-4`}>Nothing to review.</p>;
  const left = people.length - shown;
  return (
    <>
      <ul
        aria-label="To review"
        className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white"
      >
        {people.slice(0, shown).map((r) => (
          <PersonReview
            key={r.person.id}
            {...r}
            title={
              <span className="font-medium">
                {shownName(r.person.name, r.person.email)?.name ?? "(no name)"}
              </span>
            }
            decide={decide}
            putOff={(later) => putOff(r.person.id, later)}
          />
        ))}
      </ul>
      {left > 0 ? (
        <button
          type="button"
          className={`${button} mt-3`}
          onClick={() => setShown((n) => n + PAGE)}
        >
          Show {Math.min(PAGE, left)} more ({left} people left)
        </button>
      ) : null}
    </>
  );
}

// A sandboxed page may not open windows itself: the client does it.
document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("a[href]");
  if (!link) return;
  event.preventDefault();
  void app.openLink({ url: (link as HTMLAnchorElement).href });
});

app.onhostcontextchanged = look;
const root = createRoot(document.getElementById("root") as HTMLElement);
app.connect().then(
  () => {
    look(app.getHostContext());
    root.render(
      <StrictMode>
        <Review />
      </StrictMode>,
    );
  },
  (e) =>
    root.render(
      <p role="alert" className="p-4 text-red-700">
        Couldn't reach the chat: {String(e)}
      </p>,
    ),
);
