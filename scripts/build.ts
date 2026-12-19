/**
 * Build `dist/ambit`: one executable holding the CLI, the MCP server and the local view's page.
 * Bun's build API rather than `bun build --compile`, so the page's Tailwind is compiled too.
 */
import tailwind from "bun-plugin-tailwind";

const outfile = process.argv[2] ?? "dist/ambit";
const result = await Bun.build({
  entrypoints: ["packages/cli/src/main.ts"],
  compile: { outfile },
  minify: true,
  sourcemap: "none",
  plugins: [tailwind],
});
for (const log of result.logs) console.error(log);
if (!result.success) process.exit(1);
console.log(`Built ${outfile}`);
