import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./client";
import {
  MeetingsPage,
  MergesPage,
  PeoplePage,
  PersonPage,
  ReviewPage,
} from "./pages";

api.start();

const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 5_000 } },
});

function Nav() {
  const summary = useQuery({ queryKey: ["summary"], queryFn: api.summary });
  const s = summary.data;
  const tab =
    "rounded-md px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-200";
  const active = {
    className: `${tab} bg-stone-200 font-medium text-stone-900`,
  };
  return (
    <header className="border-b border-stone-200 bg-white">
      <nav
        aria-label="Main"
        className="mx-auto flex max-w-5xl items-center gap-2 px-6 py-3"
      >
        <span className="mr-4 font-semibold tracking-tight">Ambit</span>
        <Link
          to="/"
          className={tab}
          activeProps={active}
          activeOptions={{ exact: true }}
        >
          People{s ? ` (${s.people})` : ""}
        </Link>
        <Link to="/review" className={tab} activeProps={active}>
          To review{s && s.toReview > 0 ? ` (${s.toReview})` : ""}
        </Link>
        <Link to="/meetings" className={tab} activeProps={active}>
          Meetings
        </Link>
        <Link to="/merges" className={tab} activeProps={active}>
          Merges
        </Link>
      </nav>
      {summary.error ? (
        <p role="alert" className="bg-red-50 px-6 py-2 text-sm text-red-800">
          {summary.error.message}. Run <code>ambit open</code> again for a fresh
          link.
        </p>
      ) : null}
    </header>
  );
}

const root = createRootRoute({
  component: () => (
    <>
      <Nav />
      <main className="mx-auto max-w-5xl px-6 py-8">
        <Outlet />
      </main>
    </>
  ),
});

const personRoute = createRoute({
  getParentRoute: () => root,
  path: "/people/$id",
  component: () => {
    const { id } = personRoute.useParams();
    return <PersonPage key={id} id={id} />;
  },
});

const router = createRouter({
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/",
      component: PeoplePage,
    }),
    personRoute,
    createRoute({
      getParentRoute: () => root,
      path: "/review",
      component: ReviewPage,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/meetings",
      component: MeetingsPage,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/merges",
      component: MergesPage,
    }),
  ]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const element = document.getElementById("root");
if (element) {
  createRoot(element).render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}
