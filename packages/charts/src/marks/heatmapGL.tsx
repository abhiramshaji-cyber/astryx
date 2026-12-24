// Copyright (c) Meta Platforms, Inc. and affiliates.

/**
 * @file marks/heatmapGL.tsx
 * @output WebGL heatmap — 2D grid of colored cells on canvas
 *
 * Cell geometry is memoized; GL context, program, and the position/color
 * buffers are created once and reused across redraws, then released (context
 * eagerly lost) on unmount. Handles context loss/restore and empty/NaN data.
 */

import {useRef, useEffect, useMemo, useState} from 'react';
import {
  DEFAULT_SERIES_COLOR,
  isUtilityMarkType,
  type SeriesDef,
  type ResolvedPoint,
} from '../types';
import {isBandScale} from '../utils';
import type {ScaleBand} from 'd3-scale';
import {
  hexToGL,
  getWebGLContext,
  setupGLState,
  sizeCanvas,
  mountCanvasOverSVG,
  createProgram,
  registerContextLossHandlers,
  loseContext,
} from '../webgl';
import {
  heatmapHook,
  installHeatmapTable,
  type CellBox,
  type CellMode,
  type CellModel,
  type CellPick,
  type CellSession,
  type HeatmapCells,
  type HeatmapPair,
  type HeatmapTableProps,
} from './heatmapHook';
import {placeCard} from '../cardPlacement';
import {VisuallyHidden, useTranslator} from '@astryxdesign/core';
import {formatValueText} from '../valueText';

export interface HeatmapGLOptions {
  xKey: string;
  yKey: string;
  valueKey: string;
  colorRange: string[];
  domain?: [number, number];
  cellGap?: number;
}

type ResolvedHeatmapPairs = {
  readonly pairs: ReadonlyMap<string, ReadonlyMap<string, HeatmapPair>>;
  readonly firstRow: ReadonlyMap<string, number>;
};

// The pairs of each data array per key set, for the latest layout, so the
// table and the tooltip share one pass over the rows per layout. A new layout
// resolves again, as Chart's layout reads the rows again, so rows changed in
// place show once the chart lays out again.
const resolvedPairs = new WeakMap<
  readonly Record<string, unknown>[],
  {scope: object; byKeys: Map<string, ResolvedHeatmapPairs>}
>();

/**
 * Each pair's value: the last finite value in data order among the rows that
 * name it, so a later missing row never erases it. Also the first row of each
 * x category, whose x value the row header formats. One pass over the rows
 * per data array, key set and `scope`: the chart's x scale, which every
 * layout makes anew.
 */
export function resolveHeatmapPairs(
  data: readonly Record<string, unknown>[],
  {xKey, yKey, valueKey}: HeatmapCells,
  scope: object,
): ResolvedHeatmapPairs {
  const key = `${xKey}\u0000${yKey}\u0000${valueKey}`;
  let entry = resolvedPairs.get(data);
  if (entry?.scope !== scope) {
    entry = {scope, byKeys: new Map()};
    resolvedPairs.set(data, entry);
  }
  const {byKeys} = entry;
  const cached = byKeys.get(key);
  if (cached) {
    return cached;
  }
  const pairs = new Map<string, Map<string, HeatmapPair>>();
  const firstRow = new Map<string, number>();
  for (let i = 0; i < data.length; i++) {
    const d = data[i];
    const x = String(d[xKey]);
    if (!firstRow.has(x)) {
      firstRow.set(x, i);
    }
    const value = d[valueKey];
    if (typeof value === 'number' && Number.isFinite(value)) {
      let row = pairs.get(x);
      if (!row) {
        row = new Map();
        pairs.set(x, row);
      }
      row.set(String(d[yKey]), {value, index: i});
    }
  }
  const resolved = {pairs, firstRow};
  byKeys.set(key, resolved);
  return resolved;
}

/**
 * A band axis's steps. Each category's step is centered on its band and as
 * wide as the scale's step, so the steps tile the axis, cell gaps included.
 */
interface BandSteps {
  /** Where the first step starts, in plot px. */
  readonly origin: number;
  readonly step: number;
  readonly categories: readonly string[];
}

function bandSteps(scale: ScaleBand<string>): BandSteps {
  const categories = scale.domain();
  const step = scale.step();
  const first = categories.length > 0 ? scale(categories[0]) : undefined;
  return {
    origin: first == null ? 0 : first + scale.bandwidth() / 2 - step / 2,
    step,
    categories,
  };
}

/**
 * The index of the category whose step holds `position`, or null outside
 * every step. A position on a boundary shared by two steps is in the later.
 */
function stepAt(steps: BandSteps, position: number): number | null {
  if (!(steps.step > 0) || !Number.isFinite(position)) {
    return null;
  }
  const index = Math.floor((position - steps.origin) / steps.step);
  return index >= 0 && index < steps.categories.length ? index : null;
}

/** The box the mark paints a filled cell in: both steps less the cell gap. */
function cellPaintBox(
  columns: BandSteps,
  rows: BandSteps,
  column: number,
  row: number,
  cellGap: number,
): CellBox {
  return {
    x: columns.origin + column * columns.step + cellGap / 2,
    y: rows.origin + row * rows.step + cellGap / 2,
    width: Math.max(0, columns.step - cellGap),
    height: Math.max(0, rows.step - cellGap),
  };
}

/**
 * A one-heatmap chart's cells for the tooltip. The steps, the category
 * indexes and each pair's value are built once per layout and data, so a move
 * costs one step lookup per axis.
 */
function cellModel(
  def: SeriesDef,
  cells: HeatmapCells,
  xScale: ScaleBand<string>,
  yScale: ScaleBand<string>,
  data: readonly Record<string, unknown>[],
): CellModel {
  const columns = bandSteps(xScale);
  const rows = bandSteps(yScale);
  const columnIndex = new Map(columns.categories.map((c, i) => [c, i]));
  const rowIndex = new Map(rows.categories.map((r, i) => [r, i]));
  const {pairs, firstRow} = resolveHeatmapPairs(data, cells, xScale);
  const paintBox = (column: number, row: number) =>
    cellPaintBox(columns, rows, column, row, cells.cellGap);
  return {
    def,
    cells,
    columnIndex,
    rowIndex,
    pairs,
    firstRow,
    pick(x, y) {
      const column = stepAt(columns, x);
      const row = stepAt(rows, y);
      return column == null || row == null
        ? null
        : {column: columns.categories[column], row: rows.categories[row]};
    },
    paintBox,
    hovered(pick, rowData, textContext) {
      const column = columnIndex.get(pick.column);
      const row = rowIndex.get(pick.row);
      if (column == null || row == null) {
        return null;
      }
      const value = pairs.get(pick.column)?.get(pick.row)?.value ?? null;
      const xIndex = firstRow.get(pick.column);
      return {
        column,
        row,
        xValue: xIndex == null ? pick.column : rowData[xIndex][cells.xKey],
        seriesValue: {
          key: def.key,
          label: pick.row,
          color: def.color ?? def._resolvedColor ?? DEFAULT_SERIES_COLOR,
          type: def.type,
          value,
          formattedValue: formatValueText(value, undefined, textContext),
        },
      };
    },
    anchor(column, row, left, top) {
      const box = paintBox(column, row);
      return {
        left: left + box.x,
        top: top + box.y,
        right: left + box.x + box.width,
        bottom: top + box.y + box.height,
      };
    },
  };
}

/**
 * The cell-mode state of one mounted ChartTooltip. A move within the picked
 * cell's steps changes nothing, unless a scroll or resize moved the cell on
 * screen.
 */
function cellSession(): CellSession {
  let pick: CellPick | null = null;
  let stale = true;
  return {
    current: () => pick,
    clear() {
      pick = null;
    },
    markStale() {
      stale = true;
    },
    move(e, model, place) {
      const next = e.nearest == null ? null : model.pick(e.x, e.y);
      if (pick?.column === next?.column && pick?.row === next?.row) {
        if (next != null && stale) {
          place();
        }
        return undefined;
      }
      pick = next;
      return next;
    },
    place(model, view) {
      const column = pick ? model.columnIndex.get(pick.column) : undefined;
      const row = pick ? model.rowIndex.get(pick.row) : undefined;
      const {svg} = view;
      if (!svg || column == null || row == null || view.hidden) {
        view.hideLayer();
        return;
      }
      view.showLayer();
      const layerHost = view.card.parentElement;
      if (!layerHost) {
        return;
      }
      const svgRect = svg.getBoundingClientRect();
      // A cell card mirrors in a right-to-left region; the x-group and point
      // cards do not.
      const {x, y} = placeCard(
        model.anchor(
          column,
          row,
          svgRect.left + view.margin.left,
          svgRect.top + view.margin.top,
        ),
        {width: layerHost.offsetWidth, height: layerHost.offsetHeight},
        {width: window.innerWidth, height: window.innerHeight},
        view.placement,
        {
          flipBelow: true,
          mirror:
            getComputedStyle(svg.parentElement ?? svg).direction === 'rtl',
        },
      );
      stale = false;
      view.setCardPosition(current =>
        current.x === x && current.y === y ? current : {x, y},
      );
    },
    attach(view, picked, setOverlay, place) {
      if (!picked) {
        view.hideLayer();
        return;
      }
      // Open the Layer before the first read, so the open and its placement
      // cost one layout.
      if (view.hidden) {
        view.hideLayer();
      } else {
        view.showLayer();
      }
      const {svg} = view;
      const parent = svg?.parentElement;
      if (svg && parent) {
        const svgRect = svg.getBoundingClientRect();
        const parentRect = parent.getBoundingClientRect();
        const overlay = {
          left: svgRect.left + view.margin.left - parentRect.left,
          top: svgRect.top + view.margin.top - parentRect.top,
        };
        setOverlay(current =>
          current?.left === overlay.left && current.top === overlay.top
            ? current
            : overlay,
        );
      }
      if (!view.hidden && place) {
        place();
      }
    },
  };
}

const cellMode: CellMode = {
  select(series, xScale, yScale, data) {
    const primary = series.filter(s => !isUtilityMarkType(s.type));
    const cells =
      primary.length === 1 ? heatmapHook.records.get(primary[0]) : undefined;
    return cells && yScale && isBandScale(xScale)
      ? cellModel(primary[0], cells, xScale, yScale, data)
      : null;
  },
  session: cellSession,
};

const VERT = `
  attribute vec2 a_position;
  attribute vec3 a_color;
  uniform vec2 u_resolution;
  varying vec3 v_color;
  void main() {
    vec2 clip = (a_position / u_resolution) * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
    v_color = a_color;
  }
`;

const FRAG = `
  precision mediump float;
  varying vec3 v_color;
  void main() {
    gl_FragColor = vec4(v_color, 1.0);
  }
`;

function sampleRamp(
  ramp: [number, number, number][],
  t: number,
): [number, number, number] {
  if (ramp.length === 0) {
    return [0, 0, 0];
  }
  const c = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  if (ramp.length === 1) {
    return ramp[0];
  }
  const s = c * (ramp.length - 1);
  const lo = Math.floor(s);
  const hi = Math.min(lo + 1, ramp.length - 1);
  const f = s - lo;
  return [
    ramp[lo][0] + f * (ramp[hi][0] - ramp[lo][0]),
    ramp[lo][1] + f * (ramp[hi][1] - ramp[lo][1]),
    ramp[lo][2] + f * (ramp[hi][2] - ramp[lo][2]),
  ];
}

type HeatmapGLLocations = {
  aPosition: number;
  aColor: number;
  uResolution: WebGLUniformLocation | null;
};

/**
 * Inline component — manages the heatmap WebGL canvas. Rows use the chart's
 * shared y band scale so cells stay aligned with the left axis' category labels.
 */
function HeatmapGLCanvas({
  data,
  xKey,
  yKey,
  valueKey,
  xScale,
  yBandScale,
  colorRange,
  domain: domainProp,
  cellGap,
  width,
  height,
}: {
  data: Record<string, unknown>[];
  xKey: string;
  yKey: string;
  valueKey: string;
  xScale: ScaleBand<string>;
  yBandScale: ScaleBand<string>;
  colorRange: string[];
  domain?: [number, number];
  cellGap: number;
  width: number;
  height: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const glRef = useRef<WebGLRenderingContext | null>(null);
  const programRef = useRef<WebGLProgram | null>(null);
  const posBufferRef = useRef<WebGLBuffer | null>(null);
  const colBufferRef = useRef<WebGLBuffer | null>(null);
  const locsRef = useRef<HeatmapGLLocations | null>(null);
  const markerRef = useRef<SVGGElement>(null);
  // Bumped on context restore to force the draw effect to rebuild + repaint.
  const [contextEpoch, setContextEpoch] = useState(0);

  const ramp = useMemo(() => colorRange.map(hexToGL), [colorRange]);

  const domain = useMemo((): [number, number] => {
    if (domainProp) {
      return domainProp;
    }
    let min = Infinity,
      max = -Infinity;
    for (const d of data) {
      const v = d[valueKey];
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < min) {
          min = v;
        }
        if (v > max) {
          max = v;
        }
      }
    }
    // No finite values → neutral [0, 1] so t/ramp math never yields NaN.
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return [0, 1];
    }
    return [min, max];
  }, [data, valueKey, domainProp]);

  // Build interleaved triangle geometry (2 triangles/cell) + per-vertex colors.
  // Memoized so redraws (resize, context restore) don't re-walk the dataset.
  const geometry = useMemo(() => {
    const positions: number[] = [];
    const colors: number[] = [];
    const [dMin, dMax] = domain;
    const range = dMax - dMin || 1;
    const gap = cellGap;
    const xBW = xScale.bandwidth();
    const yBW = yBandScale.bandwidth();
    // Heatmap cells fill their full slot (step), not just the band width. The
    // shared x-scale carries bar-style padding (~0.2), so sizing cells to the
    // bandwidth leaves gaps between columns while the local y-scale stays tight —
    // an asymmetric, sparse grid. Sizing to the step and centering on the band
    // keeps cells contiguous (a real heatmap); cellGap alone controls spacing.
    const xStep = typeof xScale.step === 'function' ? xScale.step() : xBW;
    const yStep = yBandScale.step();

    for (const d of data) {
      const xVal = xScale(String(d[xKey]));
      const yVal = yBandScale(String(d[yKey]));
      if (xVal == null || yVal == null) {
        continue;
      }

      const raw = d[valueKey];
      const v = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
      const t = (v - dMin) / range;
      const [r, g, b] = sampleRamp(ramp, t);

      const xc = xVal + xBW / 2;
      const yc = yVal + yBW / 2;
      const x0 = xc - xStep / 2 + gap / 2;
      const x1 = xc + xStep / 2 - gap / 2;
      const y0 = yc - yStep / 2 + gap / 2;
      const y1 = yc + yStep / 2 - gap / 2;

      positions.push(x0, y0, x1, y0, x0, y1, x1, y0, x1, y1, x0, y1);
      for (let i = 0; i < 6; i++) {
        colors.push(r, g, b);
      }
    }

    return {
      positions: new Float32Array(positions),
      colors: new Float32Array(colors),
      vertexCount: positions.length / 2,
    };
  }, [data, xKey, yKey, valueKey, xScale, yBandScale, domain, ramp, cellGap]);

  // Mount the canvas outside the SVG and wire context-loss recovery.
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) {
      return;
    }
    if (!canvasRef.current) {
      canvasRef.current = document.createElement('canvas');
    }
    const canvas = canvasRef.current;
    const detach = mountCanvasOverSVG(marker, canvas, width, height);
    const unregister = registerContextLossHandlers(
      canvas,
      () => {
        glRef.current = null;
        programRef.current = null;
        posBufferRef.current = null;
        colBufferRef.current = null;
        locsRef.current = null;
      },
      () => setContextEpoch(e => e + 1),
    );
    return () => {
      unregister();
      detach?.();
    };
  }, [width, height]);

  // Draw. Context, program, and both buffers are created once and reused.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || height <= 0) {
      return;
    }

    sizeCanvas(canvas, width, height);

    if (!glRef.current) {
      glRef.current = getWebGLContext(canvas);
    }
    const gl = glRef.current;
    if (!gl || gl.isContextLost()) {
      return;
    }

    if (!programRef.current) {
      programRef.current = createProgram(gl, VERT, FRAG);
      locsRef.current = null;
    }
    const program = programRef.current;
    if (!program) {
      return;
    }

    if (!posBufferRef.current) {
      posBufferRef.current = gl.createBuffer();
    }
    if (!colBufferRef.current) {
      colBufferRef.current = gl.createBuffer();
    }
    const posBuffer = posBufferRef.current;
    const colBuffer = colBufferRef.current;
    if (!posBuffer || !colBuffer) {
      return;
    }

    if (!locsRef.current) {
      locsRef.current = {
        aPosition: gl.getAttribLocation(program, 'a_position'),
        aColor: gl.getAttribLocation(program, 'a_color'),
        uResolution: gl.getUniformLocation(program, 'u_resolution'),
      };
    }
    const locs = locsRef.current;

    gl.viewport(0, 0, canvas.width, canvas.height);
    setupGLState(gl);
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geometry.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(locs.aPosition);
    gl.vertexAttribPointer(locs.aPosition, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, colBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geometry.colors, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(locs.aColor);
    gl.vertexAttribPointer(locs.aColor, 3, gl.FLOAT, false, 0, 0);

    gl.uniform2f(locs.uResolution, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, geometry.vertexCount);
  }, [geometry, width, height, contextEpoch]);

  // Release all GL resources on unmount.
  useEffect(() => {
    return () => {
      const gl = glRef.current;
      if (gl) {
        if (posBufferRef.current) {
          gl.deleteBuffer(posBufferRef.current);
        }
        if (colBufferRef.current) {
          gl.deleteBuffer(colBufferRef.current);
        }
        if (programRef.current) {
          gl.deleteProgram(programRef.current);
        }
        loseContext(gl);
      }
      glRef.current = null;
      programRef.current = null;
      posBufferRef.current = null;
      colBufferRef.current = null;
      locsRef.current = null;
      // A context lost on purpose stays lost, and the canvas would hand it
      // back. If the effects run again on this instance (StrictMode, a
      // hidden and shown Activity), they mount a fresh canvas instead.
      canvasRef.current = null;
    };
  }, []);

  if (width <= 0 || height <= 0) {
    return null;
  }
  return <g ref={markerRef} />;
}

/**
 * WebGL heatmap. Renders a 2D grid of colored cells using triangles.
 *
 * The rows are categorical: declaring `layout.yBandKey` makes the chart build a
 * shared y band scale over `yKey`, so a left `<ChartAxis>` renders the row
 * labels aligned to each cell (instead of a meaningless linear value axis).
 * Columns use the chart's x band scale.
 *
 * @example
 * ```
 * series={[heatmapGL({
 *   xKey: 'hour', yKey: 'day', valueKey: 'count',
 *   colorRange: ['#f0f9ff', '#1e40af'],
 * })]}
 * ```
 */
export function heatmapGL(options: HeatmapGLOptions): SeriesDef {
  const {xKey, yKey, valueKey, colorRange} = options;
  const cellGap = options.cellGap ?? 1;

  const def: SeriesDef = {
    type: 'heatmapGL',
    key: `heatmap-${valueKey}`,
    // The value drives cell COLOR, not a linear y-domain — no data keys keeps the
    // heatmap out of the shared linear y-scale / left axis / value tooltip.
    // `yBandKey` makes the chart build a categorical y band scale over the rows
    // so the left axis shows the row labels aligned to each cell.
    dataKeys: [],
    layout: {yBandKey: yKey},

    resolve(ctx) {
      // The canvas handles its own cell layout; resolve only exposes row/column
      // centers (for hover) using the shared band scales.
      const {data, xScale, yBandScale} = ctx;
      const points: ResolvedPoint[] = [];
      if (!('bandwidth' in xScale) || !yBandScale) {
        return points;
      }
      const xs = xScale as ScaleBand<string>;
      for (let i = 0; i < data.length; i++) {
        const d = data[i];
        const px = (xs(String(d[xKey])) ?? 0) + xs.bandwidth() / 2;
        const py =
          (yBandScale(String(d[yKey])) ?? 0) + yBandScale.bandwidth() / 2;
        points.push({px, py, py0: py, dataIndex: i});
      }
      return points;
    },

    render(_resolved, ctx) {
      // Needs a categorical x (columns) and the shared y band scale (rows).
      if (!('bandwidth' in ctx.xScale) || !ctx.yBandScale) {
        return null;
      }
      return (
        <HeatmapGLCanvas
          data={ctx.data}
          xKey={xKey}
          yKey={yKey}
          valueKey={valueKey}
          xScale={ctx.xScale as ScaleBand<string>}
          yBandScale={ctx.yBandScale}
          colorRange={colorRange}
          domain={options.domain}
          cellGap={cellGap}
          width={ctx.width}
          height={ctx.height}
        />
      );
    },
  };
  heatmapHook.records.set(def, {xKey, yKey, valueKey, cellGap});
  installHeatmapTable(HeatmapDataTable);
  heatmapHook.cellMode = cellMode;
  return def;
}

/**
 * One heatmap's hidden text alternative. Within the chart's cell limit it is a
 * table,
 * a row per x category and a column per row category. Above that, a summary
 * stands in. The summary reads only the resolved pairs and counts every other
 * cell missing, so it never builds the grid.
 */
function HeatmapDataTable({
  data,
  formatXValue,
  cells,
  seriesKey,
  seriesLabel,
  xCategories,
  rowCategories,
  label,
  textContext,
  maxCells,
  scope,
}: HeatmapTableProps) {
  const t = useTranslator();
  const name = seriesLabel ?? seriesKey;
  const gridSize = xCategories.length * rowCategories.length;
  if (gridSize === 0) {
    return null;
  }
  const {pairs, firstRow} = resolveHeatmapPairs(data, cells, scope);
  const xText = (category: string) => {
    const index = firstRow.get(category);
    return index == null
      ? category
      : formatValueText(data[index][cells.xKey], formatXValue, textContext);
  };
  const caption = t('@astryx.chart.heatmapTableCaption', {
    label,
    series: name,
  });

  if (gridSize <= maxCells) {
    return (
      <VisuallyHidden as="div">
        <table>
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{cells.xKey}</th>
              {rowCategories.map(row => (
                <th key={row} scope="col">
                  {row}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {xCategories.map(x => (
              <tr key={x}>
                <th scope="row">{xText(x)}</th>
                {rowCategories.map(row => (
                  <td key={row}>
                    {formatValueText(
                      pairs.get(x)?.get(row)?.value,
                      undefined,
                      textContext,
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </VisuallyHidden>
    );
  }

  const xs = new Set(xCategories);
  const rows = new Set(rowCategories);
  let filled = 0;
  let min: (HeatmapPair & {x: string; row: string}) | null = null;
  let max: (HeatmapPair & {x: string; row: string}) | null = null;
  for (const [x, byRow] of pairs) {
    if (!xs.has(x)) {
      continue;
    }
    for (const [row, pair] of byRow) {
      if (!rows.has(row)) {
        continue;
      }
      filled++;
      // A tie names the value that comes first in data order.
      if (
        min == null ||
        pair.value < min.value ||
        (pair.value === min.value && pair.index < min.index)
      ) {
        min = {...pair, x, row};
      }
      if (
        max == null ||
        pair.value > max.value ||
        (pair.value === max.value && pair.index < max.index)
      ) {
        max = {...pair, x, row};
      }
    }
  }
  const place = (cell: {x: string; row: string}) =>
    t('@astryx.chart.heatmapCellPlace', {column: xText(cell.x), row: cell.row});
  const valueText = (value: number) =>
    formatValueText(value, undefined, textContext);
  return (
    <VisuallyHidden as="div">
      <p>{t('@astryx.chart.dataSummaryCaption', {label: caption})}</p>
      <ul>
        <li>
          {min == null || max == null
            ? t('@astryx.chart.dataSummaryEntryNoValues', {
                name,
                points: gridSize,
                missing: gridSize,
              })
            : t('@astryx.chart.dataSummaryEntry', {
                name,
                points: gridSize,
                min: valueText(min.value),
                minPlace: place(min),
                max: valueText(max.value),
                maxPlace: place(max),
                missing: gridSize - filled,
              })}
        </li>
      </ul>
    </VisuallyHidden>
  );
}
