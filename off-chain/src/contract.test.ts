import { vestingScript } from "@contracts-library/meshjs";
import { toPlutusData } from "@meshsdk/core-cst";
import { resolveScriptHash } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  bundledBlueprint,
  decodeListingDatum,
  decodeSettingsFees,
  deriveScripts,
  type FeeConfig,
  hasBundledBlueprint,
  holderName,
  listingDatumToData,
  marketFee,
  positionIdFromSeed,
  protocolSettingsToData,
  referenceName,
  Unlockd,
} from "./contract.js";

// Offline unit tests: encodings, ids and script derivation. The devnet
// round-trip lives in contract.integration.test.ts.

const LIBRARY_VESTING_HASH = "22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1";
const TREASURY =
  "addr_test1qz304d75ref4hjwayeaz2eztp3y0wmqf086uvaja4fcvmj0jvg9eesrfyzt542es0ts4y3upccgzjjx4vhgzwnpf37hswzr0hz";
const ADMIN = "a2fab7d41e535bc9dd267a256458c48f76c0979f5c6765daa70cddc9";

const cbor = (d: Parameters<typeof toPlutusData>[0]) => toPlutusData(d).toCbor();

const deployment = Unlockd.planDeployment({
  seed: { txHash: "ab".repeat(32), outputIndex: 1 },
  admin: { kind: "key", hash: ADMIN },
  applyDelay: 3_600_000,
  networkId: 0,
});

describe("ids and names", () => {
  it("derives the same position id as the on-chain position_id", () => {
    // on-chain test: position_id_matches_off_chain
    const seed = { txHash: `${"00".repeat(29)}000001`, outputIndex: 0 };
    expect(positionIdFromSeed(seed)).toBe("d7fe829bc1202d4b45654a9f8d017ed3132639e28f419564a348a8c6");
  });

  it("uses CIP-67 labels 100 and 222", () => {
    expect(referenceName("ff")).toBe("000643b0ff");
    expect(holderName("ff")).toBe("000de140ff");
  });

  it("gives different ids to different seeds", () => {
    const a = positionIdFromSeed({ txHash: "11".repeat(32), outputIndex: 0 });
    const b = positionIdFromSeed({ txHash: "11".repeat(32), outputIndex: 1 });
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{56}$/);
  });
});

describe("fees", () => {
  const fees: FeeConfig = { treasury: TREASURY, mintFee: 2_000_000n, marketFeeBps: 100n, minMarketFee: 1_000_000n };

  it("charges max(floor, bps) like the on-chain market_fee", () => {
    expect(marketFee(fees, 50_000_000n)).toBe(1_000_000n);
    expect(marketFee(fees, 500_000_000n)).toBe(5_000_000n);
  });

  it("round-trips the settings value through CBOR", () => {
    // SettingsDatum = Constr 0 [current, None, None]
    const datum = cbor({
      alternative: 0,
      fields: [protocolSettingsToData(fees), { alternative: 1, fields: [] }, { alternative: 1, fields: [] }],
    });
    expect(decodeSettingsFees(datum, 0)).toEqual(fees);
  });
});

describe("listings", () => {
  it("round-trips a listing datum through CBOR", () => {
    const listing = {
      seller: { kind: "key" as const, hash: ADMIN },
      payout: TREASURY,
      positionId: "d7fe829bc1202d4b45654a9f8d017ed3132639e28f419564a348a8c6",
      price: 50_000_000n,
    };
    expect(decodeListingDatum(cbor(listingDatumToData(listing)), 0)).toEqual(listing);
  });
});

describe.runIf(hasBundledBlueprint())("scripts", () => {
  it("bundles the unchanged ContractsLibrary linear_vesting validator", () => {
    const ours = bundledBlueprint?.validators.find((v) => v.title === "linear_vesting.linear_vesting.spend");
    expect(ours?.hash).toBe(LIBRARY_VESTING_HASH);
    expect(resolveScriptHash(vestingScript().code, "V3")).toBe(LIBRARY_VESTING_HASH);
  });

  it("derives a consistent deployment", () => {
    const s = deriveScripts(deployment);
    expect(s.vestingHash).toBe(LIBRARY_VESTING_HASH);
    for (const h of [s.settingsPolicy, s.positionHash, s.marketHash]) expect(h).toMatch(/^[0-9a-f]{56}$/);
    expect(new Set([s.settingsPolicy, s.positionHash, s.marketHash, s.vestingHash]).size).toBe(4);
    for (const a of [s.settingsAddress, s.vestingAddress, s.marketAddress]) expect(a.startsWith("addr_test1w")).toBe(true);
  });

  it("changes every protocol hash when the settings seed changes", () => {
    const other = Unlockd.planDeployment({
      seed: { txHash: "ab".repeat(32), outputIndex: 2 },
      admin: { kind: "key", hash: ADMIN },
      applyDelay: 3_600_000,
      networkId: 0,
    });
    const [a, b] = [deriveScripts(deployment), deriveScripts(other)];
    expect(a.settingsPolicy).not.toBe(b.settingsPolicy);
    expect(a.positionHash).not.toBe(b.positionHash);
    expect(a.marketHash).not.toBe(b.marketHash);
    expect(a.vestingHash).toBe(b.vestingHash);
  });
});
