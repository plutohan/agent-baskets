// @solana/web3.js for both worlds: the browser page loads the IIFE build (window.solanaWeb3) before any module;
// Node imports the package.
export const web3 = globalThis.solanaWeb3 ?? (await import("@solana/web3.js"));
