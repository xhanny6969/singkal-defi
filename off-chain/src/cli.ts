import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { MeshWallet, output } from "@meshsdk/core";
import type { BuiltTx } from "@meshsdk/core";

import { deriveScripts, hasBundledBlueprint, paymentKeyHash, Unlockd } from "./contract.js";
import {
  createProvider,
  createUnlockdFromEnv,
  createWallet,
  type DeploymentRecord,
  loadEnv,
  readDeployment,
  type UnlockdEnv,
  writeDeployment,
} from "./node.js";

// Command line for Unlockd. Run through the Justfile, e.g.
//   just -f off-chain/Justfile cli status
//   just -f off-chain/Justfile cli deploy
//   just -f off-chain/Justfile cli mint 20 30        # vest 20 ada over 30 minutes
//   just -f off-chain/Justfile cli claim <id>
// `--as buyer` signs with BUYER_MNEMONIC instead of MNEMONIC.

const ADA = 1_000_000n;
const DAY = 24 * 60 * 60 * 1000;

function usage(): never {
  console.log(`Usage: cli <command> [args] [--as buyer]
  status                     blueprint, environment, deployment
  new-wallet [buyer]         write a fresh test mnemonic to off-chain/.env.local
  address                    wallet address and balance
  deploy [applyDelayMinutes] launch fee settings + register the position script
  mint <ada> <minutes>       vest <ada> over <minutes>, mint the holder token
  positions | listings       what is live
  claim <id>                 claim what has vested (burns the pair at the end)
  list <id> <ada>            list a position for sale
  buy <id>                   buy the listing of a position
  delist <id>                withdraw your listing
  send <address> <ada>       fund another test wallet`);
  process.exit(1);
}

const args = process.argv.slice(2);
const asIndex = args.indexOf("--as");
const role = asIndex >= 0 ? args.splice(asIndex, 2)[1] : "issuer";
const [command, ...rest] = args;

function envFor(): UnlockdEnv {
  const result = loadEnv();
  if (!result.ok) {
    console.error(`Missing configuration: ${result.missing.join(", ")}`);
    process.exit(1);
  }
  if (role === "buyer") {
    const words = (process.env.BUYER_MNEMONIC ?? "").trim();
    if (!words) {
      console.error("BUYER_MNEMONIC is not set (run `cli new-wallet buyer`)");
      process.exit(1);
    }
    return { ...result.env, mnemonic: words.split(/\s+/) };
  }
  return result.env;
}

function requireDeployment(env: UnlockdEnv): DeploymentRecord {
  const dep = readDeployment(env.network);
  if (!dep) {
    console.error(`No deployments/${env.network}.json yet: run \`cli deploy\` first.`);
    process.exit(1);
  }
  return dep;
}

/**
 * Build with retries: a public indexer can lag a few seconds behind the
 * transaction we just waited for, so the first build may still see its inputs.
 */
async function retry<T>(build: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await build();
    } catch (err) {
      if (i >= tries) throw err;
      console.log(`  build failed (${err instanceof Error ? err.message.slice(0, 120) : err}); retrying in 15 s`);
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
}

async function send(label: string, built: BuiltTx, dep?: DeploymentRecord): Promise<string> {
  await built.sign();
  await built.submit();
  console.log(`  ${label}: submitted ${built.txHash}, waiting for inclusion ...`);
  await built.awaitInclusion({ timeoutMs: 300_000 });
  console.log(`  ${label}: included`);
  // Let the indexer catch up, so the next command does not select an input
  // this transaction just spent.
  await new Promise((r) => setTimeout(r, 20_000));
  if (dep) {
    const base = role === "issuer" ? label : `${label} (${role})`;
    let key = base;
    for (let n = 2; dep.transactions?.[key]; n++) key = `${base} #${n}`;
    dep.transactions = { ...dep.transactions, [key]: built.txHash };
    writeDeployment(dep);
  }
  return built.txHash;
}

function newWallet(which: string) {
  const key = which === "buyer" ? "BUYER_MNEMONIC" : "MNEMONIC";
  const path = ".env.local";
  const text = existsSync(path) ? readFileSync(path, "utf-8") : "";
  if (new RegExp(`^${key}=.+`, "m").test(text)) {
    console.log(`${key} is already set in off-chain/.env.local; not overwriting.`);
    return;
  }
  const words = MeshWallet.brew() as string[];
  const line = `${key}=${(Array.isArray(words) ? words : String(words).split(" ")).join(" ")}`;
  const next = new RegExp(`^${key}=.*$`, "m").test(text)
    ? text.replace(new RegExp(`^${key}=.*$`, "m"), line)
    : `${text.trimEnd()}\n${line}\n`;
  writeFileSync(path, next.trimStart());
  console.log(`Wrote ${key} to off-chain/.env.local (gitignored). Fund it from the preprod faucet.`);
}

async function main() {
  if (!command) usage();

  if (command === "new-wallet") return newWallet(rest[0] ?? "issuer");

  if (command === "status") {
    console.log(`Blueprint bundled: ${hasBundledBlueprint()}`);
    const result = loadEnv();
    if (!result.ok) {
      console.log(`Environment incomplete: ${result.missing.join(", ")}`);
      return;
    }
    console.log(`Network: ${result.env.network} via ${result.env.provider.kind}`);
    const dep = readDeployment(result.env.network);
    if (!dep) return console.log("Not deployed on this network yet.");
    const s = deriveScripts(dep);
    console.log(
      JSON.stringify(
        {
          settingsPolicy: s.settingsPolicy,
          settingsAddress: s.settingsAddress,
          vestingHash: s.vestingHash,
          vestingAddress: s.vestingAddress,
          positionPolicy: s.positionHash,
          marketHash: s.marketHash,
          marketAddress: s.marketAddress,
          transactions: dep.transactions,
        },
        null,
        2,
      ),
    );
    return;
  }

  const env = envFor();

  if (command === "address") {
    const provider = createProvider(env.provider);
    const wallet = await createWallet(env, provider);
    console.log(await wallet.getChangeAddress());
    try {
      console.log(JSON.stringify(await wallet.getBalance()));
    } catch (err) {
      console.log(`(balance unavailable: ${err instanceof Error ? err.message : err})`);
    }
    return;
  }

  if (command === "deploy") {
    const existing = readDeployment(env.network);
    if (existing?.transactions?.registerPosition) {
      console.log(`Already deployed on ${env.network}; see deployments/${env.network}.json`);
      return;
    }
    // Seed the settings NFT with one of the wallet's UTxOs.
    const probe = await createUnlockdFromEnv(env, Unlockd.planDeployment({
      seed: { txHash: "00".repeat(32), outputIndex: 0 },
      admin: { kind: "key", hash: "00".repeat(28) },
      applyDelay: 0,
      networkId: env.networkId,
    }));
    const address = await probe.wallet.getChangeAddress();
    const { utxos } = await probe.unlockd.builder.readPayer(probe.wallet);
    const seed = existing?.settings.seed ?? utxos.find((u) => Object.keys(u.value).length === 1) ?? utxos[0];
    if (!seed) throw new Error(`Fund ${address} first`);
    const applyDelay = Number(rest[0] ?? 60) * 60_000;
    const dep: DeploymentRecord = existing ?? {
      network: env.network,
      ...Unlockd.planDeployment({
        seed,
        admin: { kind: "key", hash: paymentKeyHash(address) },
        applyDelay,
        networkId: env.networkId,
      }),
    };
    const { unlockd } = await createUnlockdFromEnv(env, dep);
    const s = unlockd.scripts;
    dep.scripts = {
      settingsPolicy: s.settingsPolicy,
      settingsAddress: s.settingsAddress,
      vestingHash: s.vestingHash,
      vestingAddress: s.vestingAddress,
      positionPolicy: s.positionHash,
      marketHash: s.marketHash,
      marketAddress: s.marketAddress,
    };
    writeDeployment(dep);
    if (!dep.transactions?.launchSettings) {
      const treasury = process.env.TREASURY_ADDRESS?.trim() || address;
      await send(
        "launchSettings",
        await unlockd.launchSettings({
          treasury,
          mintFee: 2n * ADA,
          marketFeeBps: 100n,
          minMarketFee: 2n * ADA,
        }),
        dep,
      );
    }
    await send("registerPosition", await unlockd.registerPosition(), dep);
    console.log(`Deployed. Record: deployments/${env.network}.json`);
    return;
  }

  const dep = requireDeployment(env);
  const { unlockd, wallet } = await createUnlockdFromEnv(env, dep);

  switch (command) {
    case "mint": {
      const ada = BigInt(rest[0] ?? usage());
      const minutes = Number(rest[1] ?? usage());
      const start = Date.now();
      const end = start + minutes * 60_000;
      const { built, positionId } = await unlockd.mintPosition({
        assets: [{ policyId: "", assetName: "", total: ada * ADA }],
        startTime: start,
        endTime: end,
        recoveryTime: end + 30 * DAY,
      });
      console.log(`Position id: ${positionId}`);
      await send(`mint:${positionId.slice(0, 8)}`, built, dep);
      return;
    }
    case "send": {
      // Fund another test wallet, e.g. the buyer: send <address> <ada>
      const to = rest[0] ?? usage();
      const amount = BigInt(Math.round(Number(rest[1] ?? usage()) * 1e6));
      const built = await unlockd.builder.build([output({ address: to, value: { lovelace: amount } })], {
        payer: wallet,
      });
      await send("send", built);
      return;
    }
    case "positions": {
      for (const p of await unlockd.positions()) {
        console.log(`${p.id}  ${new Date(p.datum.startTime).toISOString()} -> ${new Date(p.datum.endTime).toISOString()}  ${JSON.stringify(p.utxo.value, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
      }
      return;
    }
    case "listings": {
      for (const l of await unlockd.listings()) {
        console.log(`${l.datum.positionId}  price ${Number(l.datum.price) / 1e6} ada  seller ${l.datum.payout}`);
      }
      return;
    }
    case "claim": {
      const id = rest[0] ?? usage();
      await send(`claim:${id.slice(0, 8)}`, await retry(() => unlockd.claim(id)), dep);
      return;
    }
    case "list": {
      const id = rest[0] ?? usage();
      const price = BigInt(Math.round(Number(rest[1] ?? usage()) * 1e6));
      await send(`list:${id.slice(0, 8)}`, await retry(() => unlockd.list(id, price)), dep);
      return;
    }
    case "buy":
    case "delist": {
      const id = rest[0] ?? usage();
      const listing = (await unlockd.listings()).find((l) => l.datum.positionId === id);
      if (!listing) throw new Error(`No listing for position ${id}`);
      const built = await retry(() => (command === "buy" ? unlockd.buy(listing) : unlockd.delist(listing)));
      await send(`${command}:${id.slice(0, 8)}`, built, dep);
      return;
    }
    default:
      usage();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exit(1);
});
