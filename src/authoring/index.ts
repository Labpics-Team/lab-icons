export {
  compileDesignSpec,
  DesignSpecError,
  designSpecContract,
  lowerDesignSpec,
  parseDesignSpec,
} from './design-spec.js';
export type {
  CompileDesignSpecOptions,
  DesignAnchor,
  DesignComposition,
  DesignDecorator,
  DesignGeometry,
  DesignNegativeSpace,
  DesignPaint,
  DesignPart,
  DesignSpec,
  DesignSpecErrorCode,
  DesignSpecGlyph,
  LoweredDesignPart,
  LoweredDesignSpec,
} from './design-spec.js';
export { renderGlyphSvg } from '../ir/render.js';
export type { SymbolSource, SymbolVariantSource, SymbolSourcePart } from './symbol-source.js';

export { compileDesignSymbol } from './design-symbol.js';
export type { DesignSymbolGesture, DesignSymbolOptions } from './design-symbol.js';
