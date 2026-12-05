/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Offline checks for the 3D canvas click-intent state machine, trajectory
 * undo/clear geometry lifecycle, playback Rx read-only rendering, and GPU
 * disposal of dynamic layers. Runs headless (no DOM, no WebGL, no backend):
 *
 *   npm run check:canvas-interaction
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  clearWaypoints,
  onActiveModeChange,
  resolveClickIntent,
  selectRxRenderPosition,
  togglePathDrawing,
  undoWaypoint,
  withPlacementMode,
  type InteractionState,
} from '../src/lib/canvasInteraction.ts';
import { clearGroup, disposeObject3D } from '../src/lib/threeDisposal.ts';
import { buildTrajectoryObjects, enuToThree, TRAJECTORY_ALTITUDE_M } from '../src/lib/trajectoryGeometry.ts';
import { enuToLatLon, latLonToENU } from '../src/utils.ts';
import type { TrajectoryPoint } from '../src/types.ts';

const anchor = { latitude: 38.9226, longitude: -77.0194 };

// ── 1. Click-intent mutual exclusion ────────────────────────────────────────
{
  const idle: InteractionState = { placementMode: 'none', pathDrawingMode: false, activeMode: 'playback' };
  assert.equal(resolveClickIntent(idle), 'none', 'idle canvas ignores clicks');

  // Arming Draw Path while a device placement is armed must clear placement.
  let s = withPlacementMode(idle, 'tx');
  assert.equal(resolveClickIntent(s), 'place-tx');
  s = togglePathDrawing(s);
  assert.equal(s.placementMode, 'none', 'entering Draw Path clears placement mode');
  assert.equal(resolveClickIntent(s), 'add-waypoint');

  // Arming placement while Draw Path is on must stop drawing.
  s = withPlacementMode(s, 'rx');
  assert.equal(s.pathDrawingMode, false, 'entering RX placement stops path drawing');
  assert.equal(resolveClickIntent(s), 'place-rx');

  s = withPlacementMode(s, 'tx');
  assert.equal(resolveClickIntent(s), 'place-tx');

  // Toggling Draw Path off returns the canvas to neutral.
  s = togglePathDrawing(togglePathDrawing(withPlacementMode(idle, 'none')));
  assert.equal(resolveClickIntent(s), 'none');

  // Even a corrupt both-armed state resolves to exactly ONE outcome.
  const both = resolveClickIntent({ placementMode: 'tx', pathDrawingMode: true, activeMode: 'playback' });
  assert.equal(both, 'add-waypoint', 'conflicting state still yields a single intent');
}

// ── 2. Mode switches reset the drawing state ────────────────────────────────
{
  const drawing: InteractionState = { placementMode: 'none', pathDrawingMode: true, activeMode: 'playback' };
  for (const mode of ['link', 'heatmap'] as const) {
    const next = onActiveModeChange(drawing, mode);
    assert.equal(next.pathDrawingMode, false, `switching to ${mode} disarms Draw Path`);
    assert.equal(resolveClickIntent(next), 'none', `no lit-but-inert draw state in ${mode}`);
  }
  // A stale pathDrawingMode outside playback must never produce a waypoint.
  assert.equal(
    resolveClickIntent({ placementMode: 'none', pathDrawingMode: true, activeMode: 'link' }),
    'none',
  );
  // Staying in playback keeps the drawing state untouched.
  assert.equal(onActiveModeChange(drawing, 'playback').pathDrawingMode, true);
}

// ── 3. Waypoints: ENU → lat/lon write, polyline + markers rebuild ───────────
{
  // What the click handler does with a resolved 'add-waypoint' intent.
  const clickToWaypoint = (east: number, north: number): TrajectoryPoint => {
    const enu = { x: east, y: north, z: 0 };
    const ll = enuToLatLon(enu, anchor);
    return { lat: ll.lat, lon: ll.lon, enu };
  };

  const w1 = clickToWaypoint(12.3, -45.6);
  const roundtrip = latLonToENU(w1.lat, w1.lon, anchor);
  assert.ok(Math.abs(roundtrip.x - 12.3) < 1e-6 && Math.abs(roundtrip.y - -45.6) < 1e-6,
    'waypoint lat/lon round-trips to the clicked ENU point');

  // ENU → three.js axis convention used by the renderer.
  const v = enuToThree({ x: 1, y: 2, z: 3 });
  assert.deepEqual([v.x, v.y, v.z], [1, 3, -2]);

  // Rebuild the trajectory layer exactly like drawTrajectory3D does.
  const group = new THREE.Group();
  const rebuild = (pts: TrajectoryPoint[]) => {
    clearGroup(group);
    buildTrajectoryObjects(pts).forEach((o) => group.add(o));
  };

  let pts = [w1, clickToWaypoint(30, 10), clickToWaypoint(-5, 55)];
  rebuild(pts);
  // 1 polyline + 3 markers, hovering at the trajectory altitude.
  assert.equal(group.children.length, 4);
  assert.ok(group.children.every((c) => Math.abs(c.position.y - TRAJECTORY_ALTITUDE_M) < 1e-9 || c.type === 'Line'));

  // Undo removes the last waypoint; line + markers redraw with no leftovers.
  pts = undoWaypoint(pts);
  assert.equal(pts.length, 2);
  rebuild(pts);
  assert.equal(group.children.length, 3, 'undo leaves 1 line + 2 markers');

  // Down to a single point: marker only, no degenerate line.
  pts = undoWaypoint(pts);
  rebuild(pts);
  assert.equal(group.children.length, 1);
  assert.equal(group.children[0].type, 'Mesh');

  // Undo on an empty path is a no-op, not a crash.
  assert.deepEqual(undoWaypoint([]), []);

  // Clear empties the layer completely — no residual geometry.
  rebuild([w1, clickToWaypoint(1, 1), clickToWaypoint(2, 2)]);
  pts = clearWaypoints();
  rebuild(pts);
  assert.equal(pts.length, 0);
  assert.equal(group.children.length, 0, 'clear leaves no trajectory geometry behind');
}

// ── 4. Playback Rx rendering is read-only ───────────────────────────────────
{
  const rx = Object.freeze({ enu: Object.freeze({ x: 1, y: 2, z: 0 }), height: 1.5 });
  const mobility = { x: 50, y: 60, z: 3 };

  const playback = selectRxRenderPosition('playback', mobility, rx, () => {
    throw new Error('rooftop lookup must not run for a playback sample');
  });
  assert.deepEqual(playback.enu, { x: 50, y: 60, z: 0 });
  assert.equal(playback.height, 3, 'playback height comes from the solved sample');

  const link = selectRxRenderPosition('link', mobility, rx, () => 10);
  assert.deepEqual(link.enu, { x: 1, y: 2, z: 0 }, 'outside playback the editable rx is used');
  assert.equal(link.height, 11.5, 'rx height sits on the rooftop');

  // No mobility sample in playback → fall back to the editable rx, unmutated.
  const fallback = selectRxRenderPosition('playback', null, rx, () => 0);
  assert.deepEqual(fallback.enu, { x: 1, y: 2, z: 0 });
  assert.deepEqual(rx.enu, { x: 1, y: 2, z: 0 }, 'rx state is never written by rendering');
}

// ── 5. Disposal: dynamic layers release every GPU resource ──────────────────
{
  // Count dispose events on every geometry/material/texture in a subtree.
  const trackDisposal = (root: THREE.Object3D) => {
    let tracked = 0;
    let disposed = 0;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) {
        tracked++;
        mesh.geometry.addEventListener('dispose', () => disposed++);
      }
      const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const m of mats) {
        tracked++;
        m.addEventListener('dispose', () => disposed++);
        const tex = (m as THREE.SpriteMaterial).map;
        if (tex) {
          tracked++;
          tex.addEventListener('dispose', () => disposed++);
        }
      }
    });
    return { get tracked() { return tracked; }, get disposed() { return disposed; } };
  };

  // A group mimicking the dynamic layers: trajectory line+markers, a ray line,
  // a heatmap InstancedMesh, and a textured label sprite.
  const buildLayer = () => {
    const layer = new THREE.Group();
    buildTrajectoryObjects([
      { lat: 0, lon: 0, enu: { x: 0, y: 0, z: 0 } },
      { lat: 0, lon: 0, enu: { x: 10, y: 0, z: 0 } },
      { lat: 0, lon: 0, enu: { x: 10, y: 10, z: 0 } },
    ]).forEach((o) => layer.add(o));

    const ray = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 2, 3)]),
      new THREE.LineBasicMaterial(),
    );
    layer.add(ray);

    const heatmap = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial(), 8);
    let instancedDisposed = false;
    heatmap.addEventListener('dispose', () => { instancedDisposed = true; });
    layer.add(heatmap);

    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.Texture() }));
    layer.add(sprite);

    return { layer, wasInstancedDisposed: () => instancedDisposed };
  };

  // Repeated rebuild cycles (scene reload / performance-mode toggles) must
  // dispose everything each time — nothing accumulates.
  for (let cycle = 0; cycle < 5; cycle++) {
    const { layer, wasInstancedDisposed } = buildLayer();
    const count = trackDisposal(layer);
    clearGroup(layer);
    assert.equal(layer.children.length, 0, `cycle ${cycle}: layer emptied`);
    assert.equal(count.disposed, count.tracked, `cycle ${cycle}: every geometry/material/texture disposed`);
    assert.ok(count.tracked > 0);
    assert.ok(wasInstancedDisposed(), `cycle ${cycle}: InstancedMesh buffers released`);
  }

  // disposeObject3D handles material arrays and objects without geometry.
  const multi = new THREE.Mesh(new THREE.BoxGeometry(), [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()]);
  const bare = new THREE.Group();
  bare.add(multi);
  const count = trackDisposal(bare);
  disposeObject3D(bare);
  assert.equal(count.disposed, count.tracked);
  assert.equal(count.tracked, 3); // 1 geometry + 2 materials
}

process.stdout.write('Canvas interaction, trajectory lifecycle & disposal checks: PASS\n');
