// Chain access for the browser: the recorded preprod deployment, a provider
// chosen from the environment, and CIP-30 wallet discovery.
import {
  BlockfrostProvider,
  KoiosProvider,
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

export function providerLabel(): string {
  if (env.VITE_BLOCKFROST_PROJECT_ID) return "Blockfrost";
  if (env.VITE_DEMETER_API_KEY) return "Demeter";
  return "Koios";
}

export function createProvider(): UnlockdProvider {
  if (env.VITE_BLOCKFROST_PROJECT_ID) return new BlockfrostProvider(env.VITE_BLOCKFROST_PROJECT_ID);
  if (env.VITE_DEMETER_API_KEY) {
    return new BlockfrostProvider(
      `https://${env.VITE_DEMETER_API_KEY}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`,
    );
  }
  if (env.VITE_KOIOS_API_KEY) return new KoiosProvider("preprod", env.VITE_KOIOS_API_KEY);
  return new KoiosProvider("https://preprod.koios.rest/api/v1");
}

export const provider = createProvider();

export function makeUnlockd(wallet?: TxWallet): Unlockd | undefined {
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
