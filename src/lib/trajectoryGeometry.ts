/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Trajectory polyline + waypoint-marker geometry for the 3D studio.
 * Pure three.js object construction (no DOM, no WebGL context) so the
 * offline check script can rebuild paths exactly like the live scene.
 */

import * as THREE from 'three';
import { ENUVector, TrajectoryPoint } from '../types';

// Map ENU Vector to Three.js vector
// East (X) -> +X
// North (Y) -> -Z
// Up (Z) -> +Y
export function enuToThree(v: ENUVector): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.z, -v.y);
}

// Hover the path slightly above the ground slab so it never z-fights it.
export const TRAJECTORY_ALTITUDE_M = 0.35;

/**
 * Build the polyline + endpoint/waypoint markers for a trajectory.
 * Returns fresh objects every call — the caller clears (and disposes) the
 * previous generation, so undo/clear never leave stale geometry behind.
 */
export function buildTrajectoryObjects(points: TrajectoryPoint[]): THREE.Object3D[] {
  const pts = points.map((p) => enuToThree({ ...p.enu, z: TRAJECTORY_ALTITUDE_M }));
  const objects: THREE.Object3D[] = [];

  if (pts.length >= 2) {
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.95 });
    objects.push(new THREE.Line(geom, mat));
  }

  pts.forEach((pt, idx) => {
    const color = idx === 0 ? 0x10b981 : idx === pts.length - 1 ? 0xf27d26 : 0xe2e8f0;
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(idx === 0 || idx === pts.length - 1 ? 1.1 : 0.75, 12, 12),
      new THREE.MeshBasicMaterial({ color }),
    );
    marker.position.copy(pt);
    objects.push(marker);
  });

  return objects;
}
