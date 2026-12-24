/**
 * Calls to the local view's API, with the launch's token. The token arrives in the address's
 * fragment (`#token=…`), is kept for this tab only, and is taken out of the address bar at once.
 */
import type {
  FactAction,
  MutualContact,
  PersonSummary,
  PersonView,
  UpcomingMeeting,
} from "@ambit/store";
import type { ToReview } from "./review";

export type { ToReview };

const KEY = "ambit-token";

function token(): string {
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("token");
  if (fromHash) {
    sessionStorage.setItem(KEY, fromHash);
    history.replaceState(null, "", location.pathname + location.search);
  }
  return sessionStorage.getItem(KEY) ?? "";
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: {
      "x-ambit-token": token(),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok)
    throw new ApiError(
      json.error ?? `Error ${response.status}`,
      response.status,
    );
  return json as T;
}

export type Summary = {
  people: number;
  companies: number;
  sources: number;
  facts: number;
  toReview: number;
  merges: number;
  meetings: number;
};

export type Merge = {
  id: string;
  kept: { id: string; name: string | null };
  merged: string | null;
  reason: {
    by: string;
    value?: string;
    company?: string;
    fromAddress?: string;
    phone?: string;
  };
  createdAt: number;
};

export const api = {
  /** Read the token from the address now, before the router changes it. */
  start: () => void token(),
  summary: () => call<Summary>("GET", "/summary"),
  people: (q: string) =>
    call<PersonSummary[]>("GET", `/people?q=${encodeURIComponent(q)}`),
  person: (id: string) =>
    call<PersonView>("GET", `/people/${encodeURIComponent(id)}`),
  mutual: (id: string) =>
    call<MutualContact[]>("GET", `/people/${encodeURIComponent(id)}/mutual`),
  unlink: (id: string) =>
    call("POST", `/links/${encodeURIComponent(id)}/remove`, {}),
  removePage: (id: string) =>
    call("POST", `/pages/${encodeURIComponent(id)}/remove`, {}),
  exportCsv: (ids: string[]) =>
    call<{ csv: string }>("POST", "/export", { ids }),
  review: () => call<ToReview[]>("GET", "/review"),
  reviewFacts: (ids: string[], action: FactAction) =>
    call<{ done: number }>("POST", `/review/${action}`, { ids }),
  reviewLater: (id: string, later: boolean) =>
    call("POST", `/people/${encodeURIComponent(id)}/review-later`, { later }),
  fact: (id: string, action: "confirm" | "remove" | "restore") =>
    call<{ ok: true }>(
      "POST",
      `/facts/${encodeURIComponent(id)}/${action}`,
      {},
    ),
  tag: (id: string, tag: string) =>
    call("POST", `/people/${encodeURIComponent(id)}/tags`, { tag }),
  untag: (id: string, tag: string) =>
    call("POST", `/people/${encodeURIComponent(id)}/untag`, { tag }),
  closeness: (id: string, closeness: string | null) =>
    call("POST", `/people/${encodeURIComponent(id)}/closeness`, { closeness }),
  merges: () => call<Merge[]>("GET", "/merges"),
  split: (id: string) =>
    call("POST", `/merges/${encodeURIComponent(id)}/split`, {}),
  meetings: () => call<UpcomingMeeting[]>("GET", "/meetings"),
};
