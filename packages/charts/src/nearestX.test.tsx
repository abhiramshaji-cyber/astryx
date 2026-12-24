// Copyright (c) Meta Platforms, Inc. and affiliates.

/**
 * @file nearestX.test.ts
 * @input Resolved layouts built in each test, some from a seeded generator
 * @output Proof that the nearest-x lookup returns exactly what a scan of every
 *   point in series order returns, ties and null cases included, and that
 *   Chart's pointer events carry that point after data and size changes
 * @position Charts unit tests for the package-private nearest-x lookup and
 *   Chart's pointer dispatch.
 */

import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {act, render} from '@testing-library/react';
import {Chart} from './Chart';
import {useChart} from './ChartContext';
import {bar, dot, line} from './marks';
import {
  INDEX_MIN_POINTS,
  buildNearestX,
  nearestX,
  scheduleNearestX,
} from './nearestX';
import type {
  ChartContext,
  ChartPointerEvent,
  ResolvedPoint,
  SeriesDef,
} from './types';

type Layout = Map<string, ResolvedPoint[]>;

/** Chart's pointer scan before the lookup existed, kept here as the oracle. */
function scanNearest(
  resolved: Layout,
  x: number,
): ChartPointerEvent['nearest'] {
  let nearest: ChartPointerEvent['nearest'] = null;
  let bestXDist = Infinity;
  for (const [seriesKey, points] of resolved) {
    for (const p of points) {
      const xDist = Math.abs(p.px - x);
      if (xDist < bestXDist) {
        bestXDist = xDist;
        nearest = {...p, seriesKey};
      }
    }
  }
  return nearest;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A point that also carries a field a mark may add, to check the copy. */
function pt(px: number, dataIndex: number, tag = ''): ResolvedPoint {
  return {px, py: dataIndex, py0: 0, dataIndex, tag} as ResolvedPoint;
}

function layoutOf(...series: number[][]): Layout {
  return new Map(
    series.map((pxs, s) => [
      `s${s}`,
      pxs.map((px, i) => pt(px, i, `${s}:${i}`)),
    ]),
  );
}

const WIDTH = 600;

const PX_MODES = [
  'ascending',
  'descending',
  'shuffled',
  'band',
  'grouped',
  'integerGrid',
  'clipped',
  'roundingTies',
  'huge',
  'signedZero',
] as const;
type PxMode = (typeof PX_MODES)[number];

function pxFor(
  mode: PxMode,
  i: number,
  n: number,
  s: number,
  rnd: () => number,
) {
  const step = WIDTH / Math.max(n, 1);
  switch (mode) {
    case 'ascending':
      return i * step;
    case 'descending':
      return WIDTH - i * step;
    case 'shuffled':
      return rnd() * WIDTH;
    case 'band':
      // Every series sits at the same category centers.
      return (i % 12) * 50 + 25;
    case 'grouped':
      return (i % 12) * 50 + 10 + s * 8;
    case 'integerGrid':
      return Math.floor(rnd() * 20);
    case 'clipped':
      return -200 + rnd() * (WIDTH + 400);
    case 'roundingTies':
      // Gaps far below the rounding step of the distances.
      return 1e6 + Math.floor(rnd() * 8) * 1e-10;
    case 'huge':
      return (rnd() < 0.5 ? -1 : 1) * (rnd() < 0.5 ? 1.7e308 : rnd() * 1e300);
    case 'signedZero':
      return rnd() < 0.5 ? -0 : rnd() < 0.5 ? 0 : rnd() * 3;
  }
}

const NON_FINITE = [Number.NaN, Infinity, -Infinity];

interface Case {
  layout: Layout;
  cursors: number[];
  partitions: string[];
}

function generate(seed: number): Case {
  const rnd = seededRandom(seed);
  const mode = PX_MODES[seed % PX_MODES.length];
  const seriesCount = Math.floor(rnd() * 7);
  const big = seed % 97 === 0;
  const nonFiniteRate = seed % 5 === 0 ? 0.3 : seed % 5 === 1 ? 1 : 0;
  const partitions = [`mode:${mode}`, `series:${Math.min(seriesCount, 3)}`];
  if (big) {
    partitions.push('points:large');
  }
  if (nonFiniteRate === 1) {
    partitions.push('px:allNonFinite');
  }
  if (nonFiniteRate === 0.3) {
    partitions.push('px:someNonFinite');
  }

  const layout: Layout = new Map();
  for (let s = 0; s < seriesCount; s++) {
    const n = big ? 2000 : Math.floor(rnd() * 40);
    if (n === 0) {
      partitions.push('series:empty');
    }
    const points: ResolvedPoint[] = [];
    for (let i = 0; i < n; i++) {
      const px =
        rnd() < nonFiniteRate
          ? NON_FINITE[Math.floor(rnd() * 3)]
          : pxFor(mode, i, n, s, rnd);
      points.push(pt(px, i, `${s}:${i}`));
    }
    layout.set(`k${seed}-${s}`, points);
  }

  const finite = [...layout.values()]
    .flat()
    .map(p => p.px)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const cursors: number[] = [Number.NaN, Infinity, -Infinity, -0, 0, 1e308];
  for (let k = 0; k < 12; k++) {
    cursors.push(-100 + rnd() * (WIDTH + 200));
  }
  for (let k = 0; k < 8 && finite.length > 0; k++) {
    const j = Math.floor(rnd() * finite.length);
    // Exactly on a point, and exactly between two neighbours.
    cursors.push(finite[j]);
    if (j + 1 < finite.length) {
      cursors.push((finite[j] + finite[j + 1]) / 2);
    }
  }
  if (mode === 'roundingTies') {
    // Far from the points, distances round together on both sides.
    cursors.push(1e6 + 0.5e-10, 1e6 - 1, 1e6 + 3e-10);
    for (let k = 0; k < 6; k++) {
      cursors.push(-1e6 - rnd() * 1e9, 3e6 + rnd() * 1e9);
    }
  }
  return {layout, cursors, partitions};
}

describe('nearest x lookup', () => {
  it('returns what the series-order scan returns on generated layouts', () => {
    const seen = new Map<string, number>();
    let comparisons = 0;
    let picks = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const {layout, cursors, partitions} = generate(seed);
      const count = (key: string) => seen.set(key, (seen.get(key) ?? 0) + 1);
      const nearest = buildNearestX(layout);
      const total = [...layout.values()].reduce((n, p) => n + p.length, 0);
      // Before a layout's index exists, the lookup scans.
      for (const x of cursors) {
        expect(
          nearestX(layout, x),
          `before the index, seed ${seed}, x ${x}`,
        ).toEqual(scanNearest(layout, x));
      }
      const tasks: (() => void)[] = [];
      const cancel = scheduleNearestX(
        layout,
        () => true,
        task => {
          tasks.push(task);
          return () => {};
        },
      );
      const large = total >= INDEX_MIN_POINTS;
      expect(tasks).toHaveLength(large ? 1 : 0);
      expect(cancel === undefined).toBe(!large);
      for (const task of tasks) {
        task();
        count('phase:indexReady');
      }
      for (const x of cursors) {
        const expected = scanNearest(layout, x);
        const actual = nearest(x);
        expect(
          nearestX(layout, x),
          `after the index, seed ${seed}, x ${x}`,
        ).toEqual(expected);
        if (expected) {
          picks++;
          const d = Math.abs(expected.px - x);
          const tied = new Set<number>();
          for (const points of layout.values()) {
            for (const p of points) {
              if (Math.abs(p.px - x) === d) {
                tied.add(p.px);
              }
            }
          }
          const tiedPx = [...tied];
          if (tiedPx.filter(px => px < x).length > 1) {
            count('tie:roundedLeft');
          }
          if (tiedPx.filter(px => px > x).length > 1) {
            count('tie:roundedRight');
          }
          if (tiedPx.some(px => px < x) && tiedPx.some(px => px > x)) {
            count('tie:bothSides');
          }
        } else {
          count('result:null');
        }
        expect(actual, `seed ${seed}, x ${x}`).toEqual(expected);
        comparisons++;
      }
      for (const p of partitions) {
        seen.set(p, (seen.get(p) ?? 0) + 1);
      }
    }
    expect(comparisons).toBeGreaterThan(80_000);
    expect(picks).toBeGreaterThan(40_000);
    for (const p of [
      ...PX_MODES.map(m => `mode:${m}`),
      'series:0',
      'series:1',
      'series:2',
      'series:3',
      'series:empty',
      'points:large',
      'px:allNonFinite',
      'px:someNonFinite',
      'result:null',
      'tie:roundedLeft',
      'tie:roundedRight',
      'tie:bothSides',
      'phase:indexReady',
    ]) {
      expect(seen.get(p) ?? 0, p).toBeGreaterThan(5);
    }
  });

  const evenly = (n: number) => Array.from({length: n}, (_, i) => i * 0.5);
  const collect = (tasks: (() => void)[]) => (task: () => void) => {
    tasks.push(task);
    return () => {};
  };

  it('schedules an index only from INDEX_MIN_POINTS points', () => {
    const below: (() => void)[] = [];
    const small = layoutOf(evenly(INDEX_MIN_POINTS - 2), [1]);
    expect(scheduleNearestX(small, () => true, collect(below))).toBeUndefined();
    expect(below).toHaveLength(0);

    const at: (() => void)[] = [];
    const layout = layoutOf(evenly(INDEX_MIN_POINTS - 1), [1]);
    expect(scheduleNearestX(layout, () => true, collect(at))).toBeTypeOf(
      'function',
    );
    expect(at).toHaveLength(1);
  });

  it("builds a layout's index once, and only while it is wanted", () => {
    const tasks: (() => void)[] = [];
    let wanted = false;
    const layout = layoutOf(evenly(INDEX_MIN_POINTS));
    scheduleNearestX(layout, () => wanted, collect(tasks));
    tasks[0]();
    // Not wanted, so no index: the layout can schedule again.
    expect(scheduleNearestX(layout, () => wanted, collect(tasks))).toBeTypeOf(
      'function',
    );
    wanted = true;
    tasks[1]();
    expect(nearestX(layout, 7.1)).toEqual(scanNearest(layout, 7.1));
    // Built: a layout never schedules a second build.
    expect(
      scheduleNearestX(layout, () => true, collect(tasks)),
    ).toBeUndefined();
    expect(tasks).toHaveLength(2);
    // Another layout object has no index yet.
    expect(
      scheduleNearestX(new Map(layout), () => true, collect(tasks)),
    ).toBeTypeOf('function');
  });

  it('gives a tie between series to the earlier series', () => {
    const layout = layoutOf([10, 20], [20, 10]);
    expect(buildNearestX(layout)(10)).toMatchObject({
      seriesKey: 's0',
      dataIndex: 0,
    });
    expect(buildNearestX(layout)(20)).toMatchObject({
      seriesKey: 's0',
      dataIndex: 1,
    });
  });

  it('gives a tie within a series to the earlier point', () => {
    const layout = layoutOf([30, 5, 5]);
    expect(buildNearestX(layout)(5)).toMatchObject({
      seriesKey: 's0',
      dataIndex: 1,
    });
  });

  it('gives a tie between the left and right neighbours to scan order', () => {
    // x = 15 is 5 from both 10 and 20.
    expect(buildNearestX(layoutOf([20], [10]))(15)).toMatchObject({
      seriesKey: 's0',
      px: 20,
    });
    expect(buildNearestX(layoutOf([10], [20]))(15)).toMatchObject({
      seriesKey: 's0',
      px: 10,
    });
  });

  it('treats x positions that round to the same distance as a tie', () => {
    // 100 - 1e-20 and 100 - 2e-20 both round to 100. The scan meets 1e-20
    // first, so it wins although 2e-20 is closer in exact arithmetic.
    const layout = layoutOf([1e-20], [2e-20]);
    expect(buildNearestX(layout)(100)).toEqual(scanNearest(layout, 100));
    expect(buildNearestX(layout)(100)).toMatchObject({seriesKey: 's0'});
  });

  it('returns null where the scan finds nothing', () => {
    expect(buildNearestX(new Map())(5)).toBeNull();
    expect(buildNearestX(layoutOf([], []))(5)).toBeNull();
    expect(
      buildNearestX(layoutOf([Number.NaN, Infinity, -Infinity]))(5),
    ).toBeNull();
    const layout = layoutOf([1, 2]);
    expect(buildNearestX(layout)(Number.NaN)).toBeNull();
    expect(buildNearestX(layout)(Infinity)).toBeNull();
    expect(buildNearestX(layout)(-Infinity)).toBeNull();
    // The distance overflows to Infinity, which never beats the start value.
    expect(buildNearestX(layoutOf([1.7e308]))(-1.7e308)).toBeNull();
  });

  it('skips a point with no finite x', () => {
    const layout = layoutOf([Number.NaN, 50], [Infinity, 40]);
    expect(buildNearestX(layout)(0)).toMatchObject({seriesKey: 's1', px: 40});
  });

  it('keeps -0 and every field of the point', () => {
    const layout = layoutOf([-0, 0]);
    const picked = buildNearestX(layout)(1);
    expect(picked).toEqual({
      px: -0,
      py: 0,
      py0: 0,
      dataIndex: 0,
      tag: '0:0',
      seriesKey: 's0',
    });
    expect(Object.is(picked?.px, -0)).toBe(true);
  });
});

// ─── Chart pointer events ────────────────────────────────────────────────

let resizeCallback: ResizeObserverCallback | undefined;
let observedElement: Element | undefined;
let chartContext: ChartContext | undefined;

const svgRootProto = SVGSVGElement.prototype as unknown as {
  createSVGPoint?: () => unknown;
};
const svgElementProto = SVGElement.prototype as unknown as {
  getScreenCTM?: () => unknown;
};

describe('Chart pointer events', () => {
  let originalCreateSVGPoint: typeof svgRootProto.createSVGPoint;
  let originalGetScreenCTM: typeof svgElementProto.getScreenCTM;

  beforeEach(() => {
    resizeCallback = undefined;
    observedElement = undefined;
    chartContext = undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCallback = cb;
        }
        observe(element: Element) {
          observedElement = element;
        }
        unobserve() {}
        disconnect() {}
      },
    );
    // jsdom has no SVG geometry. An identity transform maps clientX straight
    // to the plot x.
    originalCreateSVGPoint = svgRootProto.createSVGPoint;
    originalGetScreenCTM = svgElementProto.getScreenCTM;
    svgRootProto.createSVGPoint = () => {
      const point = {
        x: 0,
        y: 0,
        matrixTransform: () => ({x: point.x, y: point.y}),
      };
      return point;
    };
    svgElementProto.getScreenCTM = () => ({inverse: () => ({})});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    svgRootProto.createSVGPoint = originalCreateSVGPoint;
    svgElementProto.getScreenCTM = originalGetScreenCTM;
  });

  function CaptureContext() {
    chartContext = useChart();
    return null;
  }

  function reportWidth(width: number) {
    if (!observedElement) {
      throw new Error('Chart did not subscribe to ResizeObserver');
    }
    const target = observedElement;
    act(() => {
      resizeCallback?.(
        [{target, contentRect: {width}} as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
  }

  function chartElement(
    rows: Record<string, unknown>[],
    series: SeriesDef[],
    xDomain?: [number, number],
  ) {
    return (
      <Chart data={rows} xKey="x" xDomain={xDomain} series={series} tooltip>
        <CaptureContext />
      </Chart>
    );
  }

  /** Moves the pointer across the plot; each event must carry the scan's point. */
  function expectSweepMatchesScan() {
    const ctx = chartContext!;
    const eventRect = document.querySelector('svg rect[fill="transparent"]');
    if (!eventRect) {
      throw new Error('No event-capture rect');
    }
    const events: ChartPointerEvent[] = [];
    const stop = ctx.onPointer(e => events.push(e));
    const xs: number[] = [];
    for (let x = -20; x <= ctx.width + 20; x += 0.5) {
      xs.push(x);
    }
    act(() => {
      for (const x of xs) {
        eventRect.dispatchEvent(
          new MouseEvent('pointermove', {
            bubbles: true,
            clientX: x,
            clientY: 5,
          }),
        );
      }
    });
    stop();
    expect(events).toHaveLength(xs.length);
    events.forEach((e, i) => {
      expect(e.nearest, `x ${xs[i]}`).toEqual(scanNearest(ctx.resolved, xs[i]));
    });
    return events;
  }

  const rnd = seededRandom(7);
  const continuousRows = Array.from({length: 80}, (_, i) => ({
    // Repeated x values, one missing x and an unsorted order.
    x: i === 13 ? null : Math.floor(rnd() * 40),
    a: Math.round(rnd() * 100),
    b: Math.round(rnd() * 100),
  }));
  const bandRows = Array.from({length: 9}, (_, i) => ({
    x: `c${i}`,
    a: i * 3,
    b: 20 - i,
  }));

  it("carries the scan's point on a line chart, then after data and size change", () => {
    const series = [line('a'), line('b')];
    const {rerender} = render(chartElement(continuousRows, series, [0, 40]));
    reportWidth(600);
    const first = expectSweepMatchesScan();
    expect(first.some(e => e.nearest?.seriesKey === series[0]._uid)).toBe(true);

    const reversed = continuousRows.map(row => ({
      ...row,
      x: row.x == null ? null : 40 - row.x,
    }));
    rerender(chartElement(reversed, series, [0, 40]));
    expectSweepMatchesScan();

    reportWidth(333);
    expectSweepMatchesScan();
  });

  it("carries the scan's point on grouped bars", () => {
    render(chartElement(bandRows, [bar('a'), bar('b')]));
    reportWidth(500);
    expectSweepMatchesScan();
  });

  it("carries the scan's point on a dot chart in point mode", () => {
    render(chartElement(continuousRows, [dot('a'), dot('b')], [0, 40]));
    reportWidth(420);
    expectSweepMatchesScan();
  });

  it("carries the scan's point before and after a large layout's idle index", () => {
    const idle = new Map<number, () => void>();
    const cancelled: number[] = [];
    let next = 0;
    vi.stubGlobal('requestIdleCallback', (task: () => void) => {
      idle.set(++next, task);
      return next;
    });
    vi.stubGlobal('cancelIdleCallback', (handle: number) => {
      cancelled.push(handle);
      idle.delete(handle);
    });
    const runIdle = () =>
      act(() => {
        const tasks = [...idle.values()];
        idle.clear();
        for (const task of tasks) {
          task();
        }
      });
    const rows = (shift: number) =>
      Array.from({length: INDEX_MIN_POINTS + 200}, (_, i) => ({
        x: (i * 7919 + shift) % 1200,
        a: i % 50,
      }));
    const series = [line('a')];
    const {rerender, unmount} = render(
      chartElement(rows(0), series, [0, 1200]),
    );
    reportWidth(600);
    expect(idle.size).toBe(1);
    expectSweepMatchesScan();
    runIdle();
    expectSweepMatchesScan();

    // A new layout cancels the build of the one it replaces.
    rerender(chartElement(rows(3), series, [0, 1200]));
    const pending = [...idle.keys()];
    expect(pending).toHaveLength(1);
    rerender(chartElement(rows(5), series, [0, 1200]));
    expect(cancelled).toContain(pending[0]);
    expectSweepMatchesScan();
    runIdle();
    expectSweepMatchesScan();
    // Unmounting cancels a pending build too.
    rerender(chartElement(rows(7), series, [0, 1200]));
    const last = [...idle.keys()];
    unmount();
    expect(cancelled).toContain(last[0]);
  });

  it('carries the right point to a subscriber that joins after a layout change', () => {
    const series = [line('a')];
    const {rerender} = render(
      <Chart data={continuousRows} xKey="x" xDomain={[0, 40]} series={series}>
        <CaptureContext />
      </Chart>,
    );
    reportWidth(600);
    const eventRect = document.querySelector('svg rect[fill="transparent"]')!;
    act(() => {
      eventRect.dispatchEvent(
        new MouseEvent('pointermove', {
          bubbles: true,
          clientX: 100,
          clientY: 5,
        }),
      );
    });
    rerender(
      <Chart
        data={continuousRows.slice(0, 20)}
        xKey="x"
        xDomain={[0, 40]}
        series={series}>
        <CaptureContext />
      </Chart>,
    );
    expectSweepMatchesScan();
  });
});
