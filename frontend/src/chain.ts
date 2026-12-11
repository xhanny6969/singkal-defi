// Chain access for the browser: the recorded preprod deployment, a provider
// chosen from the environment or the visitor, and CIP-30 wallet discovery.
import {
  BlockfrostProvider,
  koiosProvider,
  type TxWallet,
  Unlockd,
  type UnlockdDeployment,
  type UnlockdProvider,
} from "@unlockd/browser";

export type DeploymentRecord = UnlockdDeployment & {
  network: string;
  scripts?: Record<string, string>;
  transactions?: Record<string, string>;
};

// Present once `just -f off-chain/Justfile cli deploy` has run on preprod.
const found = import.meta.glob<DeploymentRecord>("../../deployments/preprod.json", {
  eager: true,
  import: "default",
});
export const deployment: DeploymentRecord | undefined = Object.values(found)[0];

const env = import.meta.env;
const KEY_STORAGE = "unlockd.blockfrostProjectId";

export interface ProviderChoice {
  provider: UnlockdProvider;
  label: string;
}

/**
 * Which provider this page uses, in order:
 *   1. VITE_BLOCKFROST_PROJECT_ID or VITE_DEMETER_API_KEY from .env.local;
 *   2. a Blockfrost project id the visitor saved in this browser;
 *   3. on the dev server (`just frontend`), Koios through the same-origin
 *      proxy in vite.config.ts (Koios' public tier sends no CORS header);
 *   4. otherwise none: the page asks for a key.
 */
export function chooseProvider(): ProviderChoice | null {
  if (env.VITE_BLOCKFROST_PROJECT_ID) {
    return { provider: new BlockfrostProvider(env.VITE_BLOCKFROST_PROJECT_ID), label: "Blockfrost" };
  }
  if (env.VITE_DEMETER_API_KEY) {
    return {
      provider: new BlockfrostProvider(
        `https://${env.VITE_DEMETER_API_KEY}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`,
      ),
      label: "Demeter",
    };
  }
  const saved = localStorage.getItem(KEY_STORAGE);
  if (saved) return { provider: new BlockfrostProvider(saved), label: "Blockfrost (key saved in this browser)" };
  if (env.DEV) {
    return {
      provider: koiosProvider("preprod", env.VITE_KOIOS_API_KEY || undefined, `${window.location.origin}/koios`),
      label: "Koios (through the dev server)",
    };
  }
  return null;
}

export function saveBlockfrostKey(projectId: string): void {
  localStorage.setItem(KEY_STORAGE, projectId.trim());
}

export function forgetBlockfrostKey(): void {
  localStorage.removeItem(KEY_STORAGE);
}

export function hasSavedKey(): boolean {
  return localStorage.getItem(KEY_STORAGE) !== null;
}

export function makeUnlockd(provider: UnlockdProvider, wallet?: TxWallet): Unlockd | undefined {
  if (!deployment) return undefined;
  return new Unlockd({ provider, network: "preprod", wallet, deployment });
}

/** A CIP-30 wallet injected under window.cardano. */
export interface InjectedWallet {
  key: string;
  name: string;
  icon: string;
  enable(): Promise<Cip30Api>;
}

export interface Cip30Api {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  [method: string]: unknown;
}

export function injectedWallets(): InjectedWallet[] {
  const cardano = (window as unknown as { cardano?: Record<string, Partial<InjectedWallet>> }).cardano;
  if (!cardano) return [];
  return Object.entries(cardano)
    .filter(([, w]) => typeof w?.enable === "function" && typeof w?.name === "string")
    .map(([key, w]) => ({ key, name: w.name as string, icon: w.icon ?? "", enable: () => (w.enable as () => Promise<Cip30Api>)() }));
}

export const explorer = {
  tx: (hash: string) => `https://preprod.cardanoscan.io/transaction/${hash}`,
  address: (addr: string) => `https://preprod.cardanoscan.io/address/${addr}`,
  policy: (id: string) => `https://preprod.cardanoscan.io/tokenPolicy/${id}`,
};
