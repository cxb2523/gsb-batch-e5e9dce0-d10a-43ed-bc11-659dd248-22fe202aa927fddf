/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Click-intent state machine for the 3D digital-twin canvas.
 *
 * The same canvas accepts two competing click intents — placing a Tx/Rx
 * device and drawing receiver-trajectory waypoints in playback mode. These
 * pure functions keep the two intents mutually exclusive and predictable:
 * arming one always disarms the other, so one click produces exactly one
 * outcome. Kept React-free so the offline check script can exercise the
 * exact production logic (scripts/check-canvas-interaction.ts).
 */

import { ENUVector } from '../types';

export type PlacementMode = 'none' | 'tx' | 'rx';
export type StudioMode = 'link' | 'heatmap' | 'playback';

export interface InteractionState {
  placementMode: PlacementMode;
  pathDrawingMode: boolean;
  activeMode: StudioMode;
}

// The single outcome a canvas click can produce. 'none' = the click is
// ignored (camera orbit etc.).
export type ClickIntent = 'place-tx' | 'place-rx' | 'add-waypoint' | 'none';

/**
 * Resolve a canvas click to exactly one intent. Waypoint drawing only exists
 * in playback mode; outside it a stale `pathDrawingMode` must never make the
 * canvas swallow clicks, so it is simply not consulted.
 */
export function resolveClickIntent(state: InteractionState): ClickIntent {
  if (state.activeMode === 'playback' && state.pathDrawingMode) return 'add-waypoint';
  if (state.placementMode === 'tx') return 'place-tx';
  if (state.placementMode === 'rx') return 'place-rx';
  return 'none';
}

/** Toggle trajectory drawing. Arming it disarms device placement. */
export function togglePathDrawing(state: InteractionState): InteractionState {
  if (state.pathDrawingMode) return { ...state, pathDrawingMode: false };
  return { ...state, pathDrawingMode: true, placementMode: 'none' };
}

/** Set the device-placement mode. Arming placement disarms path drawing. */
export function withPlacementMode(state: InteractionState, mode: PlacementMode): InteractionState {
  return {
    ...state,
    placementMode: mode,
    pathDrawingMode: mode === 'none' ? state.pathDrawingMode : false,
  };
}

/**
 * Mode switches reset the drawing state: path drawing is a playback-only
 * tool, so leaving playback disarms it. Otherwise the Draw Path button would
 * come back lit while clicks do nothing (or, worse, an armed placement mode
 * would silently eat waypoint clicks).
 */
export function onActiveModeChange(state: InteractionState, mode: StudioMode): InteractionState {
  return {
    ...state,
    activeMode: mode,
    pathDrawingMode: mode === 'playback' ? state.pathDrawingMode : false,
  };
}

/** Remove the last trajectory waypoint (no-op on an empty path). */
export function undoWaypoint<T>(points: T[]): T[] {
  return points.slice(0, -1);
}

/** Drop every trajectory waypoint. */
export function clearWaypoints<T>(): T[] {
  return [];
}

/**
 * Where the receiver marker is rendered. During mobility playback the solved
 * per-step sample (`mobilityRxPosition`) is READ — the editable `rx` state is
 * never written, so scrubbing/playing can never silently move the user's
 * device configuration. Inputs are treated as immutable.
 */
export function selectRxRenderPosition(
  activeMode: StudioMode,
  mobilityRxPosition: ENUVector | null,
  rx: { enu: ENUVector; height: number },
  rooftopZ: (enu: { x: number; y: number }) => number,
): { enu: ENUVector; height: number } {
  if (activeMode === 'playback' && mobilityRxPosition) {
    return {
      enu: { x: mobilityRxPosition.x, y: mobilityRxPosition.y, z: 0 },
      height: mobilityRxPosition.z,
    };
  }
  const enu = { ...rx.enu };
  return { enu, height: rooftopZ(enu) + rx.height };
}
