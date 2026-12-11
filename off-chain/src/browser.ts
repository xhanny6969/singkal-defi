// Browser entry for the frontend: the Unlockd core plus the providers it can
// read and submit through, all from this package's single copy of MeshJS.
import { core } from "@meshsdk/core";

export * from "./contract.js";
export { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";
export type { BuiltTx, TxWallet } from "@meshsdk/core";
export { vestedQuantity } from "@contracts-library/meshjs";

/** A CIP-30 wallet returns addresses as hex bytes; listings store bech32. */
export function toBech32Address(address: string): string {
  if (address.startsWith("addr")) return address;
  return core.Address.fromBytes(address as Parameters<typeof core.Address.fromBytes>[0]).toBech32();
}
