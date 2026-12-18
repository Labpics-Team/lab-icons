import type { IconSymbol } from '../render/index.js';
/** @internal */
export function nativeSymbolSource(symbol: IconSymbol, anatomy: undefined, options: { packageName: string; exportId?: string }): {
  readonly file: string;
  readonly source: string;
  readonly bytes: Uint8Array;
};
