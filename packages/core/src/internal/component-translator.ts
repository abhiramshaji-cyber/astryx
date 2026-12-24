// Copyright (c) Meta Platforms, Inc. and affiliates.
/**
 * @file component-translator.ts
 * @input Core's component translator and English fallback registration
 * @output `@astryxdesign/core/internal/component-translator`:
 *   useComponentTranslator and registerEnglishFallback, re-exported by name
 *   so a package registers the English of only the keys it names, as Core
 *   components do, rather than the whole catalog that the public
 *   useTranslator loads
 * @position An internal entry reserved for Astryx's own packages:
 *   undocumented, outside the public API and its compatibility promise,
 *   versioned in lockstep with Core, and allowed only in Core, Lab and
 *   Charts by the `@astryx/no-core-internal-import` lint rule. Core
 *   components import the same module by relative path. Named re-exports
 *   only.
 *
 * SYNC: When modified, update scripts/sync-exports.js.
 */
export {
  registerEnglishFallback,
  useComponentTranslator,
} from '../i18n/useComponentTranslator';
