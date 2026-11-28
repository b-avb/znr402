import { PublicKey } from "@solana/web3.js";
import { AEGIS402_IDL, ZNR402_IDL } from "./znr402-idl.js";

export type { Aegis402, Znr402 } from "./znr402.js";
export { AEGIS402_IDL, ZNR402_IDL };
export const ZNR402_DEFAULT_PROGRAM_ID = new PublicKey(ZNR402_IDL.address);
export const AEGIS402_DEFAULT_PROGRAM_ID = ZNR402_DEFAULT_PROGRAM_ID;
