#!/usr/bin/env bun
/**
 * The `ambit` command's entry point. It runs unconditionally, with no `import.meta.main` check: in a
 * binary compiled by Bun's build API on Windows that check comes out false, and nothing would run.
 */
import { main } from "./main";

main(process.argv.slice(2));
