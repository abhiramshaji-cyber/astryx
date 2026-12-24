// Copyright (c) Meta Platforms, Inc. and affiliates.
/**
 * @file flat-tree.ts
 * @input Core's flat-tree helpers
 * @output `@astryxdesign/core/internal/flat-tree`: parentAcrossShadow and
 *   containsAlongFlatTree, and the node checks isNode, isDocument and
 *   isShadowRoot that hold for a node from any window, re-exported by name
 *   for Charts, whose tooltip selection that stays after a touch lifts ends
 *   on a scroll of a scroller around the chart along the flat tree, through
 *   shadow roots and slots, in the chart's own document
 * @position An internal entry reserved for Astryx's own packages:
 *   undocumented, outside the public API and its compatibility promise,
 *   versioned in lockstep with Core, and allowed only in Core, Lab and
 *   Charts by the `@astryx/no-core-internal-import` lint rule. Core components import the
 *   same module by relative path. Named re-exports only.
 *
 * SYNC: When modified, update scripts/sync-exports.js.
 */
export {containsAlongFlatTree, parentAcrossShadow} from '../utils/flatTree';
export {isDocument, isNode, isShadowRoot} from '../utils/nodeType';
