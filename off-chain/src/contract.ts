/**
 * Unlockd off-chain core: tokenized, tradable linear-vesting positions.
 *
 * Framework-agnostic (no Node-only imports), so a browser frontend imports it
 * as is. The on-chain blueprint is bundled at build time from
 * ../blueprint/plutus.json (scripts/bundle-blueprint.mjs).
 *
 * What comes from ContractsLibrary (@contracts-library/meshjs, unchanged):
 *   - the linear vesting script and its `lockParts` / `claimParts` builders,
 *     including the withdraw-0 `authorizer` wiring for script beneficiaries;
 *   - the typed settings script and its `launchParts`;
 *   - `registerWithdrawalScript`, `sortVestingBundle`, `slotStart`.
 * What is new here: the `position` and `market` scripts, their redeemers and
 * datums, and the transactions that compose them with the library.
 */
import {
  type Credential,
  claimParts,
  launchParts,
  lockParts,
  registerWithdrawalScript,
  type SettingsParams,
  settingsTypedScript,
  slotStart,
  sortVestingBundle,
  type VestedAsset,
  type VestingDatum,
  vestingScript,
} from "@contracts-library/meshjs";
import {
  applyCborEncoding,
  applyParamsToScript,
  type BuiltTx,
  deserializeAddress,
  guard,
  type IFetcher,
  type ISubmitter,
  KoiosProvider,
  mConStr0,
  mint,
  type NetworkInput,
  output,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  type TxInput,
  TxBuilder,
  type TxWallet,
  toMeshUtxo,
  toUtxo,
  type Utxo,
  type UtxoInput,
  validity,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  buyRedeemer,
  burnPositionsRedeemer,
  decodeListingDatum,
  decodeSettingsFees,
  decodeVestingDatum,
  delistRedeemer,
  type FeeConfig,
  holderName,
  type ListingDatum,
  listingDatumToData,
  marketFee,
  mintPositionRedeemer,
  outRefToData,
  positionIdFromSeed,
  protocolSettingsToData,
  referenceName,
} from "./data.js";

export * from "./data.js";

export const LANGUAGE_VERSION = "V3" as const;

/** Hex of "settings", the library's default settings NFT name. */
export const SETTINGS_TOKEN_NAME = "73657474696e6773";

/** Ada kept on vesting locks and continuations (min-UTxO head-room). */
export const LOCK_MIN_LOVELACE = 2_000_000n;

/** Smallest fee output the builders create (a tagged output needs min-UTxO). */
export const FEE_OUTPUT_MIN_LOVELACE = 1_500_000n;

/** Ada kept on the settings UTxO (NFT + inline fee configuration). */
export const SETTINGS_MIN_LOVELACE = 3_000_000n;

/**
 * How far in the past a transaction's validity starts. Nodes check the lower
 * bound against their own (lagging) tip, so "now" is unsafe; the on-chain
 * reading of an older "now" is always the conservative one.
 */
export const VALIDITY_LAG_MS = 60_000;

export type Blueprint = {
  validators: { title: string; compiledCode: string; hash?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** Match a validator by its "<validator>.<purpose>" title suffix. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const v = blueprint.validators.find(
    (x) => x.title === suffix || x.title.endsWith(`.${suffix}`),
  );
  if (!v) {
    const known = blueprint.validators.map((x) => x.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return v.compiledCode;
}

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

function requireBlueprint(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Run `just build` (the on-chain " +
        "build writes ../blueprint/plutus.json, the off-chain build bundles it).",
    );
  }
  return bundledBlueprint;
}

/** What identifies one Unlockd deployment. Everything else is derived. */
export interface UnlockdDeployment {
  networkId: 0 | 1;
  settings: {
    /** One-shot seed of the settings NFT. */
    seed: TxInput;
    proposeAuth: Credential;
    applyAuth: Credential;
    /** Minimum delay (ms) between a fee proposal and its application. */
    applyDelay: number;
    tokenName: string;
  };
}

export interface UnlockdScripts {
  settings: PlutusScript;
  settingsPolicy: string;
  settingsAddress: string;
  vesting: PlutusScript;
  vestingHash: string;
  vestingAddress: string;
  position: PlutusScript;
  /** Position policy id = withdraw-0 credential = beneficiary of every lock. */
  positionHash: string;
  market: PlutusScript;
  marketHash: string;
  marketAddress: string;
}

const scriptOf = (code: string): PlutusScript => ({ code, version: LANGUAGE_VERSION });
const hashOf = (s: PlutusScript) => resolveScriptHash(s.code, s.version);
const addressOf = (s: PlutusScript, networkId: number) =>
  serializePlutusScript(s, undefined, networkId).address;

export function settingsParams(dep: UnlockdDeployment): SettingsParams {
  return {
    seedUtxo: dep.settings.seed,
    proposeAuth: dep.settings.proposeAuth,
    applyAuth: dep.settings.applyAuth,
    applyDelay: dep.settings.applyDelay,
    settingsTokenName: dep.settings.tokenName,
  };
}

/**
 * Derive every script, hash and address of a deployment. Throws if the
 * library vesting script bundled in @contracts-library/meshjs differs from the
 * one compiled into our blueprint (they must be the same script).
 */
export function deriveScripts(
  dep: UnlockdDeployment,
  blueprint: Blueprint = requireBlueprint(),
): UnlockdScripts {
  const settings = settingsTypedScript(settingsParams(dep));
  const settingsPolicy = hashOf(settings);

  const vesting = vestingScript();
  const vestingHash = hashOf(vesting);
  const ours = hashOf(scriptOf(applyCborEncoding(findValidator(blueprint, "linear_vesting.spend"))));
  if (ours !== vestingHash) {
    throw new Error(
      `Blueprint linear_vesting (${ours}) differs from @contracts-library/meshjs (${vestingHash})`,
    );
  }

  const tokenName = dep.settings.tokenName;
  const position = scriptOf(
    applyParamsToScript(
      findValidator(blueprint, "position.mint"),
      [vestingHash, settingsPolicy, tokenName],
      "Mesh",
    ),
  );
  const positionHash = hashOf(position);
  const market = scriptOf(
    applyParamsToScript(
      findValidator(blueprint, "market.spend"),
      [positionHash, vestingHash, settingsPolicy, tokenName],
      "Mesh",
    ),
  );

  return {
    settings,
    settingsPolicy,
    settingsAddress: addressOf(settings, dep.networkId),
    vesting,
    vestingHash,
    vestingAddress: addressOf(vesting, dep.networkId),
    position,
    positionHash,
    market,
    marketHash: hashOf(market),
    marketAddress: addressOf(market, dep.networkId),
  };
}

/** A position as read from the chain. */
export interface Position {
  id: string;
  utxo: Utxo;
  datum: VestingDatum;
}

/** A listing as read from the chain. */
export interface Listing {
  utxo: Utxo;
  datum: ListingDatum;
}

export type UnlockdProvider = IFetcher & ISubmitter;

/**
 * Koios for a public network, with or without an API key. MeshJS 2.0.1's
 * `new KoiosProvider(url)` always sends `Authorization: Bearer undefined`,
 * which the public tier answers with 403 (and every read silently comes back
 * empty); the `(network)` form without a token sends no header.
 */
export function koiosProvider(
  network: "preview" | "preprod" | "mainnet",
  apiKey?: string,
  /** Another base URL for the same API, e.g. a same-origin proxy in a browser. */
  baseUrl?: string,
): UnlockdProvider {
  const name = network === "mainnet" ? "api" : network;
  const Ctor = KoiosProvider as unknown as new (network: string, token?: string) => UnlockdProvider;
  const provider = apiKey ? new Ctor(name, apiKey) : new Ctor(name);
  if (baseUrl) {
    (provider as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL =
      baseUrl;
  }
  return provider;
}

export interface UnlockdInput {
  /** Share it with a MeshWallet: a submit through it clears the UTxO cache. */
  provider: UnlockdProvider;
  /** "preprod", "preview", "mainnet", or a devnet's customNetwork(...). */
  network: NetworkInput;
  /**
   * MeshWallet (backend) or CIP-30 api (frontend): pays, signs, gets change.
   * Optional: without one, only the chain reads work.
   */
  wallet?: TxWallet;
  deployment: UnlockdDeployment;
  /** Override VALIDITY_LAG_MS (a fresh devnet has little slot history). */
  validityLagMs?: number;
}

/** Inputs to `mintPosition`. */
export interface MintPositionInput {
  /** What vests (ada is `{ policyId: "", assetName: "" }`). */
  assets: VestedAsset[];
  startTime: number;
  endTime: number;
  recoveryTime: number;
  /** Who receives the holder token (default: the wallet's change address). */
  holder?: string;
  /** Who may recover leftovers after recoveryTime (default: the wallet's key). */
  locker?: Credential;
}

const unit = (policy: string, name: string) => policy + name;

function holds(u: Utxo, assetUnit: string): boolean {
  return (u.value[assetUnit] ?? 0n) > 0n;
}

function inlineDatum(u: Utxo): string {
  if (u.datum?.type !== "inline") {
    throw new Error(`UTxO ${u.txHash}#${u.outputIndex} has no inline datum`);
  }
  return u.datum.data.content;
}

/** The payment key hash of a bech32 address. */
export function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} is not a key address`);
  return pubKeyHash;
}

export class Unlockd {
  readonly builder: TxBuilder;
  readonly scripts: UnlockdScripts;
  readonly deployment: UnlockdDeployment;
  private readonly provider: UnlockdProvider;
  private readonly maybeWallet?: TxWallet;
  private readonly validityLagMs: number;

  constructor(input: UnlockdInput) {
    this.validityLagMs = input.validityLagMs ?? VALIDITY_LAG_MS;
    this.provider = input.provider;
    this.maybeWallet = input.wallet;
    this.deployment = input.deployment;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.scripts = deriveScripts(input.deployment);
  }

  /** A new deployment whose settings NFT is seeded by `seed`. */
  static planDeployment(p: {
    seed: TxInput;
    admin: Credential;
    applyDelay: number;
    networkId: 0 | 1;
  }): UnlockdDeployment {
    return {
      networkId: p.networkId,
      settings: {
        seed: { txHash: p.seed.txHash, outputIndex: p.seed.outputIndex },
        proposeAuth: p.admin,
        applyAuth: p.admin,
        applyDelay: p.applyDelay,
        tokenName: SETTINGS_TOKEN_NAME,
      },
    };
  }

  /** POSIX ms of a validity lower bound safely in the past, at a slot start. */
  validFrom(): number {
    return slotStart(this.builder, Date.now() - this.validityLagMs);
  }

  private get wallet(): TxWallet {
    if (!this.maybeWallet) throw new Error("Connect a wallet first");
    return this.maybeWallet;
  }

  private async payer() {
    return this.builder.readPayer(this.wallet);
  }

  private async utxosAt(address: string): Promise<Utxo[]> {
    const found = await this.provider.fetchAddressUTxOs(address);
    return found.map((u) => toUtxo(u as UtxoInput));
  }

  // ------------------------------------------------------------ deploy ----

  /** Launch the fee settings (library settings_typed). Spends the seed. */
  async launchSettings(fees: FeeConfig): Promise<BuiltTx> {
    const { utxos } = await this.payer();
    const { seed } = this.deployment.settings;
    const seedUtxo = utxos.find(
      (u) => u.txHash === seed.txHash && u.outputIndex === seed.outputIndex,
    );
    if (!seedUtxo) throw new Error("The settings seed is not among the wallet's UTxOs");
    return this.builder.build(
      launchParts({
        script: this.scripts.settings,
        seedUtxo: toMeshUtxo(seedUtxo),
        datum: { current: protocolSettingsToData(fees), next: null, nextApply: null },
        applyAuth: this.deployment.settings.applyAuth,
        networkId: this.deployment.networkId,
        // The library default (1.5 ada) is below min-UTxO once the datum
        // carries a fee config with a full address.
        minUtxoLovelace: SETTINGS_MIN_LOVELACE,
      }),
      { payer: this.wallet },
    );
  }

  /** Register the position script's stake credential (once, for withdraw-0). */
  async registerPosition(): Promise<BuiltTx> {
    return this.builder.build([registerWithdrawalScript(this.scripts.position)], {
      payer: this.wallet,
    });
  }

  // ------------------------------------------------------------- reads ----

  async settingsUtxo(): Promise<Utxo> {
    const nft = unit(this.scripts.settingsPolicy, this.deployment.settings.tokenName);
    const found = (await this.utxosAt(this.scripts.settingsAddress)).find((u) => holds(u, nft));
    if (!found) throw new Error("Settings UTxO not found: launch the settings first");
    return found;
  }

  async fees(): Promise<FeeConfig> {
    return decodeSettingsFees(inlineDatum(await this.settingsUtxo()), this.deployment.networkId);
  }

  /** Every live position (vesting UTxOs holding one of our reference tokens). */
  async positions(): Promise<Position[]> {
    const policy = this.scripts.positionHash;
    const out: Position[] = [];
    for (const u of await this.utxosAt(this.scripts.vestingAddress)) {
      const ref = Object.keys(u.value).find((k) => k.startsWith(policy + "000643b0"));
      if (!ref) continue;
      try {
        out.push({ id: ref.slice(policy.length + 8), utxo: u, datum: decodeVestingDatum(inlineDatum(u)) });
      } catch {
        // not a decodable vesting datum: not ours
      }
    }
    return out;
  }

  async position(id: string): Promise<Position> {
    const found = (await this.positions()).find((p) => p.id === id);
    if (!found) throw new Error(`Position ${id} is not live`);
    return found;
  }

  async listings(): Promise<Listing[]> {
    const out: Listing[] = [];
    for (const u of await this.utxosAt(this.scripts.marketAddress)) {
      try {
        const datum = decodeListingDatum(inlineDatum(u), this.deployment.networkId);
        if (holds(u, unit(this.scripts.positionHash, holderName(datum.positionId)))) {
          out.push({ utxo: u, datum });
        }
      } catch {
        // malformed listing: ignore
      }
    }
    return out;
  }

  /** Ids of the positions whose holder token the wallet holds. */
  async heldPositionIds(): Promise<string[]> {
    const { utxos } = await this.payer();
    const prefix = this.scripts.positionHash + "000de140";
    const ids = new Set<string>();
    for (const u of utxos) {
      for (const k of Object.keys(u.value)) if (k.startsWith(prefix)) ids.add(k.slice(prefix.length));
    }
    return [...ids];
  }

  private async holderUtxo(id: string): Promise<Utxo> {
    const { utxos } = await this.payer();
    const found = utxos.find((u) => holds(u, unit(this.scripts.positionHash, holderName(id))));
    if (!found) throw new Error(`The wallet does not hold position ${id}`);
    return found;
  }

  // ------------------------------------------------------------ writes ----

  /** Lock `assets` on a linear schedule and mint the reference/holder pair. */
  async mintPosition(p: MintPositionInput): Promise<{ built: BuiltTx; positionId: string }> {
    const { utxos, changeAddress } = await this.payer();
    const seed = utxos.find((u) => Object.keys(u.value).length === 1) ?? utxos[0];
    if (!seed) throw new Error("The wallet has no UTxOs");
    const id = positionIdFromSeed(seed);
    const s = this.scripts;
    const [fees, settings] = [await this.fees(), await this.settingsUtxo()];

    const datum: VestingDatum = {
      beneficiary: { kind: "script", hash: s.positionHash },
      locker: p.locker ?? { kind: "key", hash: paymentKeyHash(changeAddress) },
      vesting: sortVestingBundle([
        ...p.assets,
        { policyId: s.positionHash, assetName: referenceName(id), total: 1n },
      ]),
      startTime: p.startTime,
      endTime: p.endTime,
      recoveryTime: p.recoveryTime,
    };

    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed }),
        mint.plutus({
          script: s.position,
          redeemer: { data: mintPositionRedeemer(seed) },
          assets: { [referenceName(id)]: 1n, [holderName(id)]: 1n },
        }),
        lockParts({ datum, networkId: this.deployment.networkId, minUtxoLovelace: LOCK_MIN_LOVELACE }),
        output({
          address: p.holder ?? changeAddress,
          value: { [unit(s.positionHash, holderName(id))]: 1n },
        }),
        output({
          address: fees.treasury,
          value: { lovelace: fees.mintFee },
          datum: { type: "inline", data: id },
        }),
        referenceInput({ utxo: settings }),
      ],
      { payer: this.wallet },
    );
    return { built, positionId: id };
  }

  /**
   * Claim what has vested. The holder token is spent (and returned as change)
   * so the position script approves; from `endTime` on, the pair is burned.
   */
  async claim(id: string, at: number = this.validFrom()): Promise<BuiltTx> {
    const pos = await this.position(id);
    const holder = await this.holderUtxo(id);
    const s = this.scripts;
    const validFrom = slotStart(this.builder, at);
    const final = validFrom >= pos.datum.endTime;
    return this.builder.build(
      [
        claimParts({
          vestingUtxo: toMeshUtxo(pos.utxo),
          datum: pos.datum,
          validFrom,
          authorizer: { scriptCbor: s.position.code, redeemer: mConStr0([]) },
          minUtxoLovelace: LOCK_MIN_LOVELACE,
        }),
        spend.pubKey({ utxo: holder }),
        final &&
          mint.plutus({
            script: s.position,
            redeemer: { data: burnPositionsRedeemer() },
            assets: { [referenceName(id)]: -1n, [holderName(id)]: -1n },
          }),
      ],
      { payer: this.wallet },
    );
  }

  /** Put the holder token of `id` up for sale at `price` lovelace. */
  async list(id: string, price: bigint): Promise<BuiltTx> {
    const { changeAddress } = await this.payer();
    await this.holderUtxo(id);
    const datum: ListingDatum = {
      seller: { kind: "key", hash: paymentKeyHash(changeAddress) },
      payout: changeAddress,
      positionId: id,
      price,
    };
    return this.builder.build(
      [
        output({
          address: this.scripts.marketAddress,
          value: { [unit(this.scripts.positionHash, holderName(id))]: 1n },
          datum: { type: "inline", data: listingDatumToData(datum) },
        }),
      ],
      { payer: this.wallet },
    );
  }

  /** Buy a listing: pay the seller and the treasury, receive the holder token. */
  async buy(listing: Listing): Promise<BuiltTx> {
    const [fees, settings, live] = [
      await this.fees(),
      await this.settingsUtxo(),
      await this.position(listing.datum.positionId),
    ];
    const fee = marketFee(fees, listing.datum.price);
    const tag = outRefToData(listing.utxo);
    return this.builder.build(
      [
        spend.plutus({
          utxo: listing.utxo,
          script: this.scripts.market,
          redeemer: { data: buyRedeemer() },
        }),
        output({
          address: listing.datum.payout,
          value: { lovelace: listing.datum.price - fee },
          datum: { type: "inline", data: tag },
        }),
        output({
          address: fees.treasury,
          // The validator accepts any amount >= fee; never below min-UTxO.
          value: { lovelace: fee > FEE_OUTPUT_MIN_LOVELACE ? fee : FEE_OUTPUT_MIN_LOVELACE },
          datum: { type: "inline", data: tag },
        }),
        referenceInput({ utxo: settings }),
        referenceInput({ utxo: live.utxo }),
        validity({ from: this.validFrom() }),
      ],
      { payer: this.wallet },
    );
  }

  /** Withdraw a listing (seller only); the holder token returns as change. */
  async delist(listing: Listing): Promise<BuiltTx> {
    if (listing.datum.seller.kind !== "key") {
      throw new Error("Script sellers delist through their own authorizer");
    }
    return this.builder.build(
      [
        spend.plutus({
          utxo: listing.utxo,
          script: this.scripts.market,
          redeemer: { data: delistRedeemer() },
        }),
        guard.pubKey({ keyHash: listing.datum.seller.hash }),
      ],
      { payer: this.wallet },
    );
  }
}
