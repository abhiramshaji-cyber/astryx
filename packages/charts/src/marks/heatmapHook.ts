// Copyright (c) Meta Platforms, Inc. and affiliates.

/**
 * @file marks/heatmapHook.ts
 * @input Nothing; the heatmapGL factory records each series it builds
 * @output The realm-shared record of built-in heatmap series, which Chart and
 *   ChartTooltip read to find a chart's heatmaps, the hidden table that the
 *   factory installs for Chart, kept per React copy, and the tooltip's cell
 *   mode
 * @position Package-internal; Chart and ChartTooltip read it, and
 *   marks/heatmapGL.tsx fills it
 *
 * Chart and ChartTooltip import only this record, not the heatmap mark, so a
 * chart without a heatmap ships none of the heatmap's code. A chart's series
 * are built before it renders, so the record is filled for the first render.
 */

import {useState, type ComponentType} from 'react';
import type {ScaleBand} from 'd3-scale';
import type {
  ChartMargin,
  ChartPointerEvent,
  ChartScale,
  ChartValueFormat,
  SeriesDef,
} from '../types';
import type {ChartTooltipPlacement} from '../ChartTooltip';
import type {ValueTextContext} from '../valueText';
import type {TooltipSeriesValue} from '../tooltip';
import type {ViewportBox} from '../cardPlacement';
import {chartsSlot} from '../sharedSlot';

/** What a built-in heatmap series reads, for the chart's tooltip and table. */
export interface HeatmapCells {
  readonly xKey: string;
  readonly yKey: string;
  readonly valueKey: string;
  readonly cellGap: number;
}

/** What Chart gives a heatmap's hidden table or summary. */
export interface HeatmapTableProps {
  readonly data: readonly Record<string, unknown>[];
  readonly formatXValue: ChartValueFormat | undefined;
  readonly cells: HeatmapCells;
  /** The series key, which names a heatmap without a label. */
  readonly seriesKey: string;
  /** The series label, if any. */
  readonly seriesLabel: string | undefined;
  /** The heatmap's 1-based place among the chart's built-in heatmaps. */
  readonly position: number;
  /** How many built-in heatmaps the chart holds. */
  readonly count: number;
  readonly xCategories: readonly string[];
  readonly rowCategories: readonly string[];
  /** The chart's resolved accessible name. */
  readonly label: string;
  readonly textContext: ValueTextContext;
  /** The most cells a hidden table holds; a summary stands in above it. */
  readonly maxCells: number;
  /** The chart's x scale, which every layout makes anew; pairs resolve once per scale and data. */
  readonly scope: object;
}

/** One pair's value and the data index of the row that supplies it. */
export interface HeatmapPair {
  readonly value: number;
  readonly index: number;
}

/** The hovered heatmap cell: its column and row categories. */
export interface CellPick {
  readonly column: string;
  readonly row: string;
}

/** A box in plot px. */
export interface CellBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The hovered cell: its indexes, its x value and its tooltip row. */
export interface HoveredCell {
  readonly column: number;
  readonly row: number;
  readonly xValue: unknown;
  readonly seriesValue: TooltipSeriesValue;
}

/** A one-heatmap chart's cells, for the tooltip, per layout and data. */
export interface CellModel {
  readonly def: SeriesDef;
  readonly cells: HeatmapCells;
  readonly columnIndex: ReadonlyMap<string, number>;
  readonly rowIndex: ReadonlyMap<string, number>;
  /** Each pair's last finite value, by column and then row category. */
  readonly pairs: ReadonlyMap<string, ReadonlyMap<string, HeatmapPair>>;
  /** The first data index of each column category. */
  readonly firstRow: ReadonlyMap<string, number>;
  /** The cell whose steps hold a plot position, or null outside every cell. */
  pick(x: number, y: number): CellPick | null;
  /** The box the mark paints a cell in, by column and row index. */
  paintBox(column: number, row: number): CellBox;
  /**
   * The picked cell while its column and row are still in the chart. Its row
   * carries the pair's last finite value, or null for a missing cell.
   */
  hovered(
    pick: CellPick,
    data: readonly Record<string, unknown>[],
    textContext: ValueTextContext,
  ): HoveredCell | null;
  /** A cell's paint box in viewport px, from the plot's viewport origin. */
  anchor(column: number, row: number, left: number, top: number): ViewportBox;
}

/** What one cell card placement reads from the tooltip when it runs. */
export interface CellCardView {
  readonly card: HTMLDivElement;
  readonly svg: SVGSVGElement | null;
  readonly margin: ChartMargin;
  readonly placement: ChartTooltipPlacement;
  /** Whether the card has no content to show. */
  readonly hidden: boolean;
  hideLayer(): void;
  showLayer(): void;
  setCardPosition(
    update: (current: {x: number; y: number}) => {x: number; y: number},
  ): void;
}

/** The plot's top-left corner inside the chart's parent, for the tint. */
export interface CellOverlay {
  readonly left: number;
  readonly top: number;
}

/** The cell-mode state of one mounted ChartTooltip: its pick and placement. */
export interface CellSession {
  /**
   * The picked cell, or null. A session that a copy of Charts without this
   * method installed has none; a caller treats that as no pick.
   */
  current?(): CellPick | null;
  /** Forgets the pick. A copy of Charts without this method installs none. */
  clear?(): void;
  /** Marks the placement stale after a page scroll or a window resize. */
  markStale(): void;
  /**
   * Picks the cell under a move. Returns the new pick, or undefined when the
   * move stays in the picked cell; such a move re-places a stale card.
   */
  move(
    e: ChartPointerEvent,
    model: CellModel,
    place: () => void,
  ): CellPick | null | undefined;
  /** Opens or closes the card and places it beside the picked cell. */
  place(model: CellModel, view: CellCardView): void;
  /**
   * After React commits the card's content: opens or closes the card, moves
   * the tint's origin with the plot, then places the card.
   */
  attach(
    view: CellCardView,
    picked: boolean,
    setOverlay: (
      update: (current: CellOverlay | null) => CellOverlay | null,
    ) => void,
    place: (() => void) | null,
  ): void;
}

/** Cell mode, as the heatmapGL factory installs it. */
export interface CellMode {
  /**
   * The cell model when the chart's only primary series is one built-in
   * heatmap with both band scales, per layout and data; otherwise null.
   */
  select(
    series: readonly SeriesDef[],
    xScale: ChartScale,
    yScale: ScaleBand<string> | undefined,
    data: readonly Record<string, unknown>[],
  ): CellModel | null;
  /** A new session for one mounted ChartTooltip. */
  session(): CellSession;
}

interface HeatmapHook {
  readonly records: WeakMap<object, HeatmapCells>;
  /** The tooltip's cell mode, which the factory installs. */
  cellMode?: CellMode;
}

interface HeatmapTables {
  /**
   * A heatmap's hidden table or summary, which the factory installs, per
   * React copy: keyed by that copy's `useState`. A table uses hooks, so it
   * renders only with the React it was written for.
   */
  readonly byReact: WeakMap<object, ComponentType<HeatmapTableProps>>;
}

// Copies of Charts share one record per realm, so a series that a copy's
// heatmapGL built is a built-in heatmap to every copy.
export const heatmapHook: HeatmapHook = chartsSlot(
  'heatmap/registry',
  1,
  (): HeatmapHook => ({records: new WeakMap()}),
  (value): value is HeatmapHook =>
    typeof value === 'object' &&
    value !== null &&
    (value as HeatmapHook).records instanceof WeakMap,
);

// The tables have a slot of their own, so the record slot keeps the shape
// that every copy of Charts accepts.
export const heatmapTables: HeatmapTables = chartsSlot(
  'heatmap/tables',
  1,
  (): HeatmapTables => ({byReact: new WeakMap()}),
  (value): value is HeatmapTables =>
    typeof value === 'object' &&
    value !== null &&
    (value as HeatmapTables).byReact instanceof WeakMap,
);

/** The heatmap table that this React copy's heatmapGL installed, if any. */
export function readHeatmapTable():
  ComponentType<HeatmapTableProps> | undefined {
  return heatmapTables.byReact.get(useState);
}

/** Installs this React copy's heatmap table. */
export function installHeatmapTable(table: ComponentType<HeatmapTableProps>) {
  heatmapTables.byReact.set(useState, table);
}

/**
 * What the built-in heatmapGL factory recorded for `def`, or undefined for a
 * series that factory did not build, whatever its `type`.
 */
export function readHeatmapCells(def: SeriesDef): HeatmapCells | undefined {
  return heatmapHook.records.get(def);
}
