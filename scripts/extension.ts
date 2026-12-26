/**
 * Build Ambit's Claude desktop extensions: one MCP Bundle (.mcpb) per platform, each holding the
 * compiled `ambit` binary and a manifest that runs `ambit mcp`. Packed and checked by Anthropic's
 * own mcpb tool.
 *
 *   bun scripts/extension.ts                 every platform Claude Desktop runs on
 *   bun scripts/extension.ts darwin-arm64    one platform (also linux-x64, for testing on CI)
 *
 * The extension uses the same database as the `ambit` command, in the system's app data folder.
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { TOOLS } from "@ambit/mcp";
import { packExtension, validateManifest } from "@anthropic-ai/mcpb";
import tailwind from "bun-plugin-tailwind";
import pkg from "../packages/cli/package.json";
import { buildInlineReview } from "../packages/web/src/inline/build";
import { signForMac } from "./sign";

const TARGETS = {
  "darwin-arm64": { bun: "bun-darwin-arm64", platform: "darwin", exe: "ambit" },
  "darwin-x64": { bun: "bun-darwin-x64", platform: "darwin", exe: "ambit" },
  "win32-x64": { bun: "bun-windows-x64", platform: "win32", exe: "ambit.exe" },
  "linux-x64": { bun: "bun-linux-x64", platform: "linux", exe: "ambit" },
} as const;
type Target = keyof typeof TARGETS;
const CLAUDE_DESKTOP: Target[] = ["darwin-arm64", "darwin-x64", "win32-x64"];

function manifest(target: Target) {
  const { platform } = TARGETS[target];
  return {
    manifest_version: "0.3",
    name: "ambit",
    display_name: "Ambit",
    version: pkg.version,
    description:
      "Know the people you know: your contacts, mail and calendar, on your own computer.",
    long_description:
      "Ambit is a personal network database that runs on your computer. It imports your contacts, learns who you are in touch with from your mail and calendar, and answers questions about the people you know: who you know at a company, what you know about someone, who has gone quiet, who is in your next meeting. It saves what you tell Claude about people as captured facts, for you to confirm or remove. Everything stays in one SQLite file you own. Set it up with the ambit command (import contacts, connect Google or Microsoft 365); this extension serves that same database to Claude.",
    author: { name: "Ambit", url: "https://github.com/jpr5/ambit" },
    repository: { type: "git", url: "https://github.com/jpr5/ambit" },
    homepage: "https://github.com/jpr5/ambit",
    documentation: "https://github.com/jpr5/ambit#readme",
    support: "https://github.com/jpr5/ambit/issues",
    license: "Elastic-2.0",
    keywords: [
      "contacts",
      "network",
      "crm",
      "people",
      "relationships",
      "local",
    ],
    server: {
      type: "binary",
      entry_point: `server/${TARGETS[target].exe}`,
      mcp_config: {
        command: `\${__dirname}/server/${TARGETS[target].exe}`,
        args: ["mcp"],
      },
    },
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
    compatibility: { platforms: [platform] },
  };
}

async function build(target: Target) {
  const dir = join("dist", "extension", target);
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, "server"), { recursive: true });
  const result = await Bun.build({
    entrypoints: ["packages/cli/src/bin.ts"],
    compile: {
      target: TARGETS[target].bun,
      outfile: join(dir, "server", TARGETS[target].exe),
    },
    minify: true,
    sourcemap: "none",
    define: { AMBIT_INLINE_REVIEW: JSON.stringify(await buildInlineReview()) },
    plugins: [tailwind],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`Building the binary for ${target} failed`);
  }
  if (TARGETS[target].platform === "darwin")
    signForMac(join(dir, "server", TARGETS[target].exe));
  await Bun.write(
    join(dir, "manifest.json"),
    `${JSON.stringify(manifest(target), null, 2)}\n`,
  );
  const out = join("dist", `ambit-${pkg.version}-${target}.mcpb`);
  // Called here, not as a command: the command has finished its work and then never exited.
  if (!validateManifest(join(dir, "manifest.json")))
    throw new Error(`${target}: manifest is not valid`);
  if (!(await packExtension({ extensionPath: dir, outputPath: out })))
    throw new Error(`${target}: packing failed`);
  console.log(`Built ${out}`);
}

const asked = process.argv.slice(2);
for (const target of asked.length > 0 ? asked : CLAUDE_DESKTOP) {
  if (!(target in TARGETS))
    throw new Error(
      `Unknown platform ${target}; use one of ${Object.keys(TARGETS).join(", ")}`,
    );
  await build(target as Target);
}
