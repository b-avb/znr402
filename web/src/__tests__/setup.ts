import "@testing-library/jest-dom/vitest";

// Restore Node's native Uint8Array in jsdom so Buffer instances pass instanceof Uint8Array
// inside @solana/web3.js, @solana/buffer-layout, and @noble/hashes.
const NativeUint8Array = Object.getPrototypeOf(
  Buffer.prototype,
).constructor as Uint8ArrayConstructor;

if (globalThis.Uint8Array !== NativeUint8Array) {
  globalThis.Uint8Array = NativeUint8Array;
}
