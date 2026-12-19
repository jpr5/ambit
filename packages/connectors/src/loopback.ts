/**
 * The loopback half of signing in from a desktop app (RFC 8252): a server on 127.0.0.1, at a port
 * the system picks, that waits for the one answer the provider sends the browser back with, then
 * shows a page saying how it went and goes away.
 */

/** A sign-in that did not finish: refused, cancelled, timed out, or answered with an error. */
export class SignInError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

const page = (title: string, line: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px system-ui;margin:4rem auto;max-width:32rem"><h1>${title}</h1><p>${line}</p></body>`;

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

export type Loopback<T> = {
  /** Where the provider is to send the browser back. */
  redirectUri: string;
  /** What `handle` made of the answer, or why there was none. */
  result: Promise<T>;
  /** Stop waiting and close the server. */
  cancel(): void;
};

/**
 * Wait for one answer carrying `state`, and pass its address to `handle`. An answer with another
 * state is turned away and the wait goes on. `redirectHost` is the name the provider is told:
 * Google takes 127.0.0.1, Microsoft wants localhost; the server listens on 127.0.0.1 either way.
 */
export function listenForAnswer<T>(options: {
  state: string;
  provider: string;
  handle: (answer: URL, redirectUri: string) => Promise<T>;
  redirectHost?: "127.0.0.1" | "localhost";
  timeoutMs?: number;
}): Loopback<T> {
  let settle!: { resolve: (value: T) => void; reject: (e: Error) => void };
  const result = new Promise<T>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // The answer can come before the caller awaits it (a refusal while the browser is still open).
  result.catch(() => undefined);
  let done = false;
  let redirectUri = "";

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/" || done)
        return new Response("Not found", { status: 404 });
      if (url.searchParams.get("state") !== options.state) {
        return html(
          page(
            "Sign-in not recognised",
            "This answer was not for Ambit's sign-in.",
          ),
          400,
        );
      }
      done = true;
      try {
        settle.resolve(await options.handle(url, redirectUri));
        return html(
          page(
            "Ambit is connected",
            "You can close this tab and go back to Ambit.",
          ),
        );
      } catch (e) {
        settle.reject(e instanceof Error ? e : new Error(String(e)));
        return html(
          page(
            "Ambit is not connected",
            "Go back to Ambit to see what happened.",
          ),
          400,
        );
      } finally {
        // Let this page reach the browser before the server goes.
        setTimeout(() => stop(false), 0);
      }
    },
  });
  redirectUri = `http://${options.redirectHost ?? "127.0.0.1"}:${server.port}/`;
  const timer = setTimeout(
    () => {
      if (done) return;
      done = true;
      settle.reject(
        new SignInError(
          `Gave up waiting for ${options.provider} sign-in`,
          "timeout",
        ),
      );
      stop();
    },
    options.timeoutMs ?? 5 * 60_000,
  );
  function stop(force = true) {
    clearTimeout(timer);
    server.stop(force);
  }
  return {
    redirectUri,
    result,
    cancel: () => {
      if (done) return;
      done = true;
      settle.reject(new SignInError("Sign-in cancelled", "cancelled"));
      stop();
    },
  };
}

/** Plain HTTP only to this computer (a local stand-in for the provider in tests); HTTPS otherwise. */
export function allowLoopbackHttp(urls: string[]): boolean {
  const plain = urls
    .map((u) => new URL(u))
    .filter((u) => u.protocol === "http:");
  return (
    plain.length > 0 &&
    plain.every((u) => u.hostname === "127.0.0.1" || u.hostname === "localhost")
  );
}
