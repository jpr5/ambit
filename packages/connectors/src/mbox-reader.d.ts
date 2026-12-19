/** mbox-reader ships no types; this is the part Ambit uses. */
declare module "mbox-reader" {
  import type { Readable } from "node:stream";
  export function mboxReader(
    input: Readable,
    options?: { gz?: boolean },
  ): AsyncGenerator<{
    returnPath: string | false;
    time: Date | false;
    content: Buffer;
    flags: string[];
    labels: string[];
    headers: Map<string, string[]>;
  }>;
}
