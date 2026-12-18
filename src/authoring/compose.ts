import type { IconSymbol } from '../render/index.js';
import { nativeSymbolSource } from './kotlin.js';

export interface ComposeSymbolOptions {
  /** Package of the generated Kotlin file, e.g. "my.app.icons". */
  readonly packageName: string;
  /** Optional Kotlin binding ID (e.g. "client-beacon"), not a change to the symbol identity. */
  readonly name?: string;
}

/** Generate one Kotlin source file for the existing Compose renderer; no SVG or JS at runtime. */
export function exportCompose(symbol: IconSymbol, { packageName, name }: ComposeSymbolOptions): Readonly<{ file: string; source: string }> {
  if (!packageName) throw new TypeError('Give the Kotlin package name for this symbol');
  const { file, source } = nativeSymbolSource(symbol, { packageName, exportId: name });
  return { file, source };
}
