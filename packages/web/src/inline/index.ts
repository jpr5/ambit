/** Set to the finished page by scripts/ when Ambit is compiled; absent when run from source. */
declare const AMBIT_INLINE_REVIEW: string | undefined;

let built: Promise<string> | undefined;

/** The inline review's page. Compiled into the binary, or built on first use when run from source. */
export function inlineReview(): Promise<string> {
  if (typeof AMBIT_INLINE_REVIEW !== "undefined")
    return Promise.resolve(AMBIT_INLINE_REVIEW);
  built ??= import("./build").then((m) => m.buildInlineReview());
  return built;
}
