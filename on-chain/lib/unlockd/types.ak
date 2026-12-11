//// Shared on-chain types for Unlockd.
////
//// Unlockd turns a ContractsLibrary linear-vesting instance into a pair of
//// CIP-68 style tokens minted by the `position` script:
////
//// - the **reference token** `(100) ++ id` is locked inside the vesting UTxO
////   (listed in the vesting bundle with `total = 1`, so the library's own
////   remainder check keeps it there until `end_time`);
//// - the **holder token** `(222) ++ id` lives in a wallet and is the bearer
////   right to claim the stream.
////
//// The vesting datum's `beneficiary` is `Script(position)`, so the library
//// validator asks the `position` script (withdraw-0) to approve each claim,
//// and that script approves only when the matching holder token is spent.

use cardano/address.{Address, Credential}
use cardano/transaction.{OutputReference}

/// CIP-67 label 100 (reference token): `000643b0`.
pub const reference_prefix: ByteArray = #"000643b0"

/// CIP-67 label 222 (user / holder token): `000de140`.
pub const holder_prefix: ByteArray = #"000de140"

/// Length in bytes of a position id (asset name = 4-byte label ++ id).
pub const position_id_length: Int = 28

/// Protocol fee configuration. Stored as the `current` value of a
/// ContractsLibrary `settings_typed` instance, wrapped in `ProtocolSettings`
/// so it has the required `Constr(0, [_])` shape.
pub type FeeConfig {
  /// Where every protocol fee is paid.
  treasury: Address,
  /// Flat fee (lovelace) paid when a position is minted.
  mint_fee: Int,
  /// Market fee in basis points of the sale price (100 = 1%).
  market_fee_bps: Int,
  /// Floor (lovelace) for the market fee.
  min_market_fee: Int,
}

/// The value held in the settings UTxO: `Constr(0, [FeeConfig])`.
pub type ProtocolSettings {
  fees: FeeConfig,
}

/// Redeemer of the `position` minting policy.
pub type PositionMintRedeemer {
  /// Mint one reference + holder pair. `seed` must be spent by the
  /// transaction; the position id is derived from it, so ids never repeat.
  MintPosition { seed: OutputReference }
  /// Burn reference + holder pairs (each exactly -1).
  BurnPositions
}

/// Datum of a market listing. The listing UTxO holds the holder token.
pub type ListingDatum {
  /// Credential allowed to delist (key signature or withdraw-0 script).
  seller: Credential,
  /// Where the seller's proceeds must be paid.
  payout: Address,
  /// The 28-byte id of the listed position.
  position_id: ByteArray,
  /// Total price paid by the buyer, in lovelace (fee included).
  price: Int,
}

/// Redeemer of the market spending validator.
pub type MarketRedeemer {
  Buy
  Delist
}
