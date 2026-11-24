import { PublicKey } from "@solana/web3.js";
import { AEGIS402_IDL } from "./aegis402-idl.js";

export type { Aegis402 } from "./aegis402.js";
export { AEGIS402_IDL };
export const AEGIS402_DEFAULT_PROGRAM_ID = new PublicKey(AEGIS402_IDL.address);
