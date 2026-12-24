/**
 * The inline review as one HTML text with its script and styles inside: a chat shows it in a sandbox
 * that loads nothing from elsewhere.
 */
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";

export async function buildInlineReview(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./review.tsx", import.meta.url))],
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [tailwind],
  });
  if (!result.success)
    throw new AggregateError(result.logs, "Building the inline review failed");
  const part = async (end: string) =>
    (
      await Promise.all(
        result.outputs.filter((o) => o.path.endsWith(end)).map((o) => o.text()),
      )
    ).join("\n");
  const js = (await part(".js")).replaceAll("</script", "<\\/script");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="ambit-ticket" content=""><title>Ambit review</title><style>${await part(".css")}</style></head><body class="text-stone-900 antialiased"><div id="root"></div><script type="module">${js}</script></body></html>`;
}
