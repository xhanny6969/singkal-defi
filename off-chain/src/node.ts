import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";

import { Unlockd, type UnlockdDeployment, type UnlockdProvider } from "./contract.js";

// Node-only helpers: configuration from the environment, provider + wallet
// wiring, and the deployment record. Frontends import the package root.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

const here = dirname(fileURLToPath(import.meta.url));
/** deployments/<network>.json at the repository root. */
export const deploymentPath = (network: string) =>
  resolve(here, "..", "..", "deployments", `${network}.json`);

/**
 * How this project reaches the chain, in order of precedence:
 *   1. INDEXER_URL (a local devnet, e.g. Yaci DevKit's `just dev`): YaciProvider;
 *   2. BLOCKFROST_PROJECT_ID: Blockfrost;
 *   3. DEMETER_API_KEY: Demeter's Blockfrost-compatible API;
 *   4. otherwise Koios (KOIOS_API_KEY optional; the public tier needs none).
 */
export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectId: string }
  | { kind: "demeter"; url: string }
  | { kind: "koios"; network: Network; apiKey?: string };

export type UnlockdEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
};

export type EnvResult = { ok: true; env: UnlockdEnv } | { ok: false; missing: string[] };

export function loadEnv(envFiles = ["../.env", ".env.local", ".env"]): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) missing.push("CARDANO_NETWORK (preview|preprod|mainnet)");

  const env = (k: string) => (process.env[k] ?? "").trim();
  let provider: ProviderConfig;
  if (env("INDEXER_URL")) {
    provider = { kind: "yaci", url: env("INDEXER_URL"), adminUrl: env("YACI_ADMIN_URL") || undefined };
  } else if (env("BLOCKFROST_PROJECT_ID")) {
    provider = { kind: "blockfrost", projectId: env("BLOCKFROST_PROJECT_ID") };
  } else if (env("DEMETER_API_KEY")) {
    provider = {
      kind: "demeter",
      url: `https://${env("DEMETER_API_KEY")}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`,
    };
  } else {
    provider = { kind: "koios", network, apiKey: env("KOIOS_API_KEY") || undefined };
  }

  const mnemonic = env("MNEMONIC");
  if (!mnemonic) missing.push("MNEMONIC (run `just -f off-chain/Justfile new-wallet`)");
  if (missing.length > 0) return { ok: false, missing };
  return {
    ok: true,
    env: { network, networkId: NETWORK_IDS[network], provider, mnemonic: mnemonic.split(/\s+/) },
  };
}

const KOIOS_URL: Record<Network, string> = {
  preview: "https://preview.koios.rest/api/v1",
  preprod: "https://preprod.koios.rest/api/v1",
  mainnet: "https://api.koios.rest/api/v1",
};

export function createProvider(config: ProviderConfig): UnlockdProvider {
  switch (config.kind) {
    case "yaci":
      return config.adminUrl ? new YaciProvider(config.url, config.adminUrl) : new YaciProvider(config.url);
    case "blockfrost":
      return new BlockfrostProvider(config.projectId);
    case "demeter":
      return new BlockfrostProvider(config.url);
    case "koios":
      return config.apiKey
        ? new KoiosProvider(config.network === "mainnet" ? "api" : config.network, config.apiKey)
        : new KoiosProvider(KOIOS_URL[config.network]);
  }
}

/**
 * The network to build for. Public networks by name; a local devnet as a
 * customNetwork whose slot clock is read from the indexer.
 */
export async function resolveNetwork(env: UnlockdEnv, provider: UnlockdProvider): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci" || !(provider instanceof YaciProvider)) return env.network;
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store has no genesis endpoint: keep 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

export async function createWallet(env: UnlockdEnv, provider: UnlockdProvider): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return wallet;
}

/** The deployment record kept in deployments/<network>.json. */
export type DeploymentRecord = UnlockdDeployment & {
  network: string;
  scripts?: Record<string, string>;
  transactions?: Record<string, string>;
};

export function readDeployment(network: string): DeploymentRecord | undefined {
  const path = deploymentPath(network);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as DeploymentRecord) : undefined;
}

export function writeDeployment(record: DeploymentRecord): void {
  writeFileSync(deploymentPath(record.network), `${JSON.stringify(record, null, 2)}\n`);
}

/** Provider + wallet + Unlockd for a deployment, from the environment. */
export async function createUnlockdFromEnv(env: UnlockdEnv, deployment: UnlockdDeployment) {
  // One provider object for wallet and builder: a submit clears its UTxO cache.
  const provider = createProvider(env.provider);
  const wallet = await createWallet(env, provider);
  const network = await resolveNetwork(env, provider);
  return { unlockd: new Unlockd({ provider, network, wallet, deployment }), wallet, provider, network };
}
