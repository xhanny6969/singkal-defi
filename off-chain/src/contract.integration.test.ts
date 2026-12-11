import { existsSync } from "node:fs";

import { claimParts } from "@contracts-library/meshjs";
import { type BuiltTx, mConStr0, MeshWallet, toMeshUtxo, YaciProvider } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint, LOCK_MIN_LOVELACE, Unlockd, type UnlockdDeployment } from "./contract.js";
import { paymentKeyHash } from "./contract.js";
import { resolveNetwork } from "./node.js";

// End-to-end round-trip of the whole protocol on a local Yaci DevKit devnet:
//
//   deploy settings (library) -> register the position script (withdraw-0)
//   -> mint a position (library lock + our mint) -> partial claim (library
//   claim, authorized by our withdraw-0) -> list -> buy (fees to treasury)
//   -> the former holder's claim is REJECTED on-chain -> final claim + burn.
//
// Runs only when a devnet is up (INDEXER_URL, set by devnet/scripts/devnet-test.sh
// during `just test`) and the blueprint is bundled; skips otherwise. With
// CARDANO_INIT_REQUIRE_DEVNET set, a live devnet without a blueprint fails.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Unlockd on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET", () => {
      throw new Error("Devnet is live but no bundled blueprint: build the on-chain component first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const step = (name: string) => console.log(`[devnet e2e +${Math.round((Date.now() - t0) / 1000)}s] ${name}`);

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90, ms = 1000): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    try {
      last = await fn();
      if (ok(last)) return last;
    } catch {
      // not indexed yet
    }
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet");
}

async function confirmed(provider: YaciProvider, txHash: string): Promise<void> {
  await poll(() => provider.fetchUTxOs(txHash), (u) => u.length > 0);
}

async function submit(provider: YaciProvider, built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  await confirmed(provider, built.txHash);
  return built.txHash;
}

async function brew(provider: YaciProvider, ada: string[]): Promise<{ wallet: MeshWallet; address: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const amount of ada) await provider.addressTopup(address, amount);
  await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= ada.length);
  return { wallet, address };
}

const lovelaceAt = async (provider: YaciProvider, address: string) =>
  (await provider.fetchAddressUTxOs(address))
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);

(canRun ? describe : describe.skip)("Unlockd on a Yaci devnet", () => {
  it("deploys, mints, claims, trades and settles a vesting position", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const issuer = await brew(provider, ["10", "10000"]);
    const buyer = await brew(provider, ["10", "1000"]);
    const treasury = await brew(provider, ["5"]);
    const treasuryStart = await lovelaceAt(provider, treasury.address);

    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const make = (wallet: MeshWallet, deployment: UnlockdDeployment) =>
      new Unlockd({ provider, network, wallet, deployment, validityLagMs: 3_000 });

    step("wallets funded");
    // --- deploy: library settings_typed + registration of our withdraw-0 script
    const seedUtxo = (await provider.fetchAddressUTxOs(issuer.address))[0];
    const deployment = Unlockd.planDeployment({
      seed: seedUtxo.input,
      admin: { kind: "key", hash: paymentKeyHash(issuer.address) },
      applyDelay: 60_000,
      networkId: 0,
    });
    const asIssuer = make(issuer.wallet, deployment);
    await submit(
      provider,
      await asIssuer.launchSettings({
        treasury: treasury.address,
        mintFee: 2_000_000n,
        marketFeeBps: 100n,
        minMarketFee: 2_000_000n,
      }),
    );
    expect((await asIssuer.fees()).treasury).toBe(treasury.address);
    await submit(provider, await asIssuer.registerPosition());

    step("settings launched, position script registered");
    // --- mint: 100 ada vesting over 40 s
    const start = Date.now();
    const end = start + 40_000;
    const { built: mintTx, positionId } = await asIssuer.mintPosition({
      assets: [{ policyId: "", assetName: "", total: 100_000_000n }],
      startTime: start,
      endTime: end,
      recoveryTime: end + 3_600_000,
    });
    await submit(provider, mintTx);
    expect((await asIssuer.positions()).map((p) => p.id)).toContain(positionId);
    expect(await asIssuer.heldPositionIds()).toContain(positionId);

    step("position minted");
    // --- partial claim by the issuer (the first holder)
    await wait(12_000);
    await submit(provider, await asIssuer.claim(positionId));
    const afterClaim = await asIssuer.position(positionId);
    expect(afterClaim.utxo.value.lovelace).toBeLessThan(100_000_000n + LOCK_MIN_LOVELACE);
    expect(afterClaim.datum.endTime).toBe(end);

    step("partial claim by the issuer");
    // --- list for 50 ada, the buyer buys it
    await submit(provider, await asIssuer.list(positionId, 50_000_000n));
    const asBuyer = make(buyer.wallet, deployment);
    const listing = (await asBuyer.listings()).find((l) => l.datum.positionId === positionId);
    expect(listing).toBeDefined();
    await submit(provider, await asBuyer.buy(listing!));
    expect(await asBuyer.heldPositionIds()).toContain(positionId);
    expect(await asIssuer.heldPositionIds()).not.toContain(positionId);

    step("listed and bought");
    // --- attack: the former holder claims without the holder token. The
    // library validator accepts the withdraw-0 as authorization, so only our
    // position script stands in the way; evaluation must fail.
    const live = await asIssuer.position(positionId);
    await expect(
      asIssuer.builder.build(
        [
          claimParts({
            vestingUtxo: toMeshUtxo(live.utxo),
            datum: live.datum,
            validFrom: asIssuer.validFrom(),
            authorizer: { scriptCbor: asIssuer.scripts.position.code, redeemer: mConStr0([]) },
            minUtxoLovelace: LOCK_MIN_LOVELACE,
          }),
        ],
        { payer: issuer.wallet },
      ),
    ).rejects.toThrow();

    step("former holder's claim rejected");
    // --- final claim by the buyer after end_time: everything out, pair burned
    await wait(Math.max(0, end - Date.now()) + 8_000);
    await submit(provider, await asBuyer.claim(positionId));
    expect((await asBuyer.positions()).map((p) => p.id)).not.toContain(positionId);
    expect(await asBuyer.heldPositionIds()).not.toContain(positionId);

    step("final claim, pair burned");
    // --- the treasury earned the mint fee (2 ada) and the market fee
    // (max(2 ada floor, 1% of 50 ada) = 2 ada)
    expect((await lovelaceAt(provider, treasury.address)) - treasuryStart).toBe(4_000_000n);
  }, 420_000);
});
