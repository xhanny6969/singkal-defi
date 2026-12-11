/**
 * Plutus data encoding and decoding for Unlockd, mirroring
 * on-chain/lib/unlockd/types.ak. Library types (VestingDatum, Credential,
 * addresses) are encoded with the @contracts-library/meshjs helpers so both
 * sides agree byte for byte.
 */
import {
  addressToData,
  credentialToData,
  type Credential,
  type VestedAsset,
  type VestingDatum,
} from "@contracts-library/meshjs";
import {
  type Data,
  deserializeDatum,
  mConStr0,
  mConStr1,
  resolveDataHash,
  serializeAddressObj,
  type TxInput,
} from "@meshsdk/core";

/** CIP-67 label 100: the reference token, locked in the vesting UTxO. */
export const REFERENCE_PREFIX = "000643b0";
/** CIP-67 label 222: the holder (bearer) token. */
export const HOLDER_PREFIX = "000de140";

export interface FeeConfig {
  /** bech32 address receiving every protocol fee. */
  treasury: string;
  /** Flat fee (lovelace) per minted position. */
  mintFee: bigint;
  /** Market fee in basis points of the sale price. */
  marketFeeBps: bigint;
  /** Floor of the market fee, in lovelace. */
  minMarketFee: bigint;
}

export interface ListingDatum {
  seller: Credential;
  /** bech32 payout address. */
  payout: string;
  positionId: string;
  price: bigint;
}

/** `blake2b_256(serialise(seed))[0..28]`, as on-chain `position_id`. */
export function positionIdFromSeed(seed: TxInput): string {
  return resolveDataHash(mConStr0([seed.txHash, seed.outputIndex])).slice(0, 56);
}

export const referenceName = (id: string) => REFERENCE_PREFIX + id;
export const holderName = (id: string) => HOLDER_PREFIX + id;

export function outRefToData(ref: TxInput): Data {
  return mConStr0([ref.txHash, ref.outputIndex]);
}

export function feeConfigToData(f: FeeConfig): Data {
  return mConStr0([
    addressToData(f.treasury),
    f.mintFee,
    f.marketFeeBps,
    f.minMarketFee,
  ]);
}

/** `ProtocolSettings { fees }`: the `Constr(0, [_])` shape settings_typed accepts. */
export function protocolSettingsToData(f: FeeConfig): Data {
  return mConStr0([feeConfigToData(f)]);
}

export const mintPositionRedeemer = (seed: TxInput): Data =>
  mConStr0([outRefToData(seed)]);
export const burnPositionsRedeemer = (): Data => mConStr1([]);
export const buyRedeemer = (): Data => mConStr0([]);
export const delistRedeemer = (): Data => mConStr1([]);

export function listingDatumToData(d: ListingDatum): Data {
  return mConStr0([
    credentialToData(d.seller),
    addressToData(d.payout),
    d.positionId,
    d.price,
  ]);
}

/** Market fee for a sale: `max(min_fee, price * bps / 10_000)`. */
export function marketFee(fees: FeeConfig, price: bigint): bigint {
  const proportional = (price * fees.marketFeeBps) / 10_000n;
  return proportional > fees.minMarketFee ? proportional : fees.minMarketFee;
}

// ------------------------------------------------------------- decoding ----

/** Plutus data as JSON (what `deserializeDatum` returns). */
type Json =
  | { constructor: number | bigint; fields: Json[] }
  | { bytes: string }
  | { int: number | bigint }
  | { list: Json[] }
  | { map: { k: Json; v: Json }[] };

function constr(j: Json, expected?: number): Json[] {
  if (!("fields" in j)) throw new Error("expected a constructor");
  if (expected !== undefined && Number(j.constructor) !== expected) {
    throw new Error(`expected constructor ${expected}, got ${j.constructor}`);
  }
  return j.fields;
}
function bytes(j: Json): string {
  if (!("bytes" in j)) throw new Error("expected bytes");
  return j.bytes;
}
function int(j: Json): bigint {
  if (!("int" in j)) throw new Error("expected an integer");
  return BigInt(j.int);
}
function list(j: Json): Json[] {
  if (!("list" in j)) throw new Error("expected a list");
  return j.list;
}

function credential(j: Json): Credential {
  const [inner] = constr(j);
  const hash = bytes(inner);
  return Number((j as { constructor: number }).constructor) === 0 ? { kind: "key", hash } : { kind: "script", hash };
}

function parse(cbor: string): Json {
  return deserializeDatum<Json>(cbor);
}

/** Decode an inline VestingDatum (library layout). */
export function decodeVestingDatum(cbor: string): VestingDatum {
  const [b, l, v, s, e, r] = constr(parse(cbor), 0);
  return {
    beneficiary: credential(b),
    locker: credential(l),
    vesting: list(v).map((a): VestedAsset => {
      const [p, n, t] = constr(a, 0);
      return { policyId: bytes(p), assetName: bytes(n), total: int(t) };
    }),
    startTime: Number(int(s)),
    endTime: Number(int(e)),
    recoveryTime: Number(int(r)),
  };
}

/** Decode a ListingDatum; `payout` comes back as bech32 for `networkId`. */
export function decodeListingDatum(cbor: string, networkId: number): ListingDatum {
  const [seller, payout, id, price] = constr(parse(cbor), 0);
  return {
    seller: credential(seller),
    // biome-ignore lint: the JSON address object is what serializeAddressObj expects
    payout: serializeAddressObj(payout as any, networkId),
    positionId: bytes(id),
    price: int(price),
  };
}

/** Decode the `current` value of the settings datum into a FeeConfig. */
export function decodeSettingsFees(cbor: string, networkId: number): FeeConfig {
  const [current] = constr(parse(cbor), 0);
  const [fees] = constr(current, 0);
  const [treasury, mintFee, bps, minFee] = constr(fees, 0);
  return {
    // biome-ignore lint: see decodeListingDatum
    treasury: serializeAddressObj(treasury as any, networkId),
    mintFee: int(mintFee),
    marketFeeBps: int(bps),
    minMarketFee: int(minFee),
  };
}
