// Copyright (c) Meta Platforms, Inc. and affiliates.

/**
 * @file utils.ts
 * @output Shared utilities for chart components
 * @position Internal helpers; consumed by mark, axis, and interaction components
 */

import type {ScaleBand} from 'd3-scale';
import type {ChartScale} from './types';
import {timeInstant, timeScaleInfo} from './timeScale';

/** Type guard for d3 band scales */
export function isBandScale(scale: ChartScale): scale is ScaleBand<string> {
  return typeof scale === 'function' && 'bandwidth' in scale;
}

/**
 * The smallest positive difference between neighbours in `sorted`, an
 * ascending list; null when there is none. Equal neighbours are skipped.
 */
export function smallestPositiveGap(sorted: readonly number[]): number | null {
  let gap = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i] - sorted[i - 1];
    if (d > 0 && d < gap) {
      gap = d;
    }
  }
  return Number.isFinite(gap) ? gap : null;
}

/** Whether a raw value is missing: null, undefined, a boolean or a blank string. */
export function isMissingValue(raw: unknown): boolean {
  return (
    raw == null ||
    typeof raw === 'boolean' ||
    (typeof raw === 'string' && raw.trim() === '')
  );
}

/** The number a continuous x scale places for a raw x, or NaN for none. */
export function continuousXValue(raw: unknown): number {
  if (isMissingValue(raw)) {
    return NaN;
  }
  const value = typeof raw === 'number' ? raw : Number(raw);
  // d3 maps an infinite value to a pixel off the range, so it gets no
  // position either.
  return Number.isFinite(value) ? value : NaN;
}

/**
 * Get the x pixel position for a datum using the chart's xKey and xScale.
 * For band scales, returns the center of the band. On a continuous scale, an
 * x without a position gives NaN. On a time axis, an x outside the Date range
 * or an axis without a domain also gives NaN.
 */
export function xPixel(
  d: Record<string, unknown>,
  xKey: string,
  xScale: ChartScale,
): number {
  const raw = d[xKey];
  if (isBandScale(xScale)) {
    return (xScale(String(raw)) ?? 0) + xScale.bandwidth() / 2;
  }
  const time = timeScaleInfo(xScale);
  if (time) {
    const instant = time.domain ? timeInstant(raw) : NaN;
    return Number.isFinite(instant) ? xScale(instant) : NaN;
  }
  const value = continuousXValue(raw);
  return Number.isFinite(value) ? xScale(value) : NaN;
}
