/**
 * Build `dist/ambit`: one executable holding the CLI, the MCP server and the local view's page.
 * Bun's build API rather than `bun build --compile`, so the page's Tailwind is compiled too.
 */
import tailwind from "bun-plugin-tailwind";
import { signForMac } from "./sign";

// Windows runs only what ends in .exe; `bun build --compile` adds it itself, the build API does not.
const named = process.argv[2] ?? "dist/ambit";
const outfile =
  process.platform === "win32" && !named.endsWith(".exe")
    ? `${named}.exe`
    : named;
const result = await Bun.build({
  entrypoints: ["packages/cli/src/bin.ts"],
  compile: { outfile },
  minify: true,
  sourcemap: "none",
  plugins: [tailwind],
});
for (const log of result.logs) console.error(log);
if (!result.success) process.exit(1);
signForMac(outfile);
console.log(`Built ${outfile}`);
