/**
 * `ambit open`: the local view, served on 127.0.0.1 for as long as the command runs. The page is
 * bundled by Bun (React, Tailwind) and compiled into the same binary as everything else.
 */
import type { Scope } from "@ambit/core";
import type { AmbitStore } from "@ambit/store";
import { createApi } from "./api";
import page from "./app/index.html";

export type LocalView = {
  /** Open this: it carries the launch's token in its fragment, which never leaves the browser. */
  url: string;
  port: number;
  /** The same for one of its pages, such as "/review". */
  link(path: string): string;
  stop(): Promise<void>;
};

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Buffer.from(bytes).toString("base64url");
}

export function startLocalView(options: {
  store: AmbitStore;
  scope: Scope;
  port?: number;
}): LocalView {
  const token = newToken();
  let hosts: string[] = [];
  const api = createApi({
    store: options.store,
    scope: options.scope,
    token,
    hosts: () => hosts,
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    // The page is bundled as it ships, everywhere: minified, no hot reloading (which TanStack
    // Router does not run under), and no development console in the browser.
    development: false,
    routes: {
      "/": page,
      "/people/*": page,
      "/review": page,
      "/merges": page,
      "/meetings": page,
      "/api/*": (request) => api.fetch(request),
    },
    fetch: () => new Response("Not found", { status: 404 }),
  });
  const port = server.port ?? 0;
  const link = (path: string) =>
    `http://127.0.0.1:${port}${path}#token=${token}`;
  hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  return {
    url: link("/"),
    link,
    port,
    stop: async () => {
      await server.stop(true);
    },
  };
}
