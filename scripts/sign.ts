/**
 * Sign a macOS binary, when AMBIT_CODESIGN_IDENTITY names a certificate in the keychain.
 *
 * The keychain remembers "Always Allow" by who signed a program and its identifier. An unsigned build
 * is known only by its hash, so every new one looks like a stranger and asks for the password again.
 */
export function signForMac(path: string): void {
  const identity = process.env.AMBIT_CODESIGN_IDENTITY;
  if (!identity || process.platform !== "darwin") return;
  const run = (...args: string[]) => {
    const result = Bun.spawnSync(["codesign", ...args]);
    if (result.exitCode !== 0)
      throw new Error(`codesign failed: ${result.stderr.toString().trim()}`);
  };
  run(
    "--force",
    "--sign",
    identity,
    "--identifier",
    "dev.ambit",
    "--timestamp=none",
    path,
  );
  run("--verify", "--strict", path);
  console.log(`Signed ${path}`);
}
