/**
 * Where sign-in tokens live: the operating system's keychain, never the database. A hosted service
 * passes its own vault behind the same three calls.
 */
export type Secrets = {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
};

const SERVICE = "dev.ambit";

/** The macOS Keychain, Windows Credential Manager or the Secret Service on Linux, through Bun.secrets. */
export function keychainSecrets(service: string = SERVICE): Secrets {
  return {
    get: async (name) => (await Bun.secrets.get({ service, name })) ?? null,
    set: (name, value) => Bun.secrets.set({ service, name, value }),
    delete: async (name) => {
      await Bun.secrets.delete({ service, name });
    },
  };
}

/** Kept in memory only: for tests, and for a run that must leave nothing behind. */
export function memorySecrets(
  initial: Record<string, string> = {},
): Secrets & { all(): Record<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    get: async (name) => values.get(name) ?? null,
    set: async (name, value) => {
      values.set(name, value);
    },
    delete: async (name) => {
      values.delete(name);
    },
    all: () => Object.fromEntries(values),
  };
}

/** The keychain names for one connected account. */
export function secretNames(provider: "google" | "microsoft", account: string) {
  const key = account.trim().toLowerCase();
  return {
    refreshToken: `${provider}:${key}:refresh-token`,
    clientSecret: `${provider}:${key}:client-secret`,
  };
}
