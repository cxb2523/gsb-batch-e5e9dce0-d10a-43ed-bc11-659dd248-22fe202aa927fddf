/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * GPU-resource disposal helpers for the 3D studio.
 *
 * three.js does not release geometries, materials, textures, or instanced
 * attribute buffers on remove() — skipping dispose() leaks VRAM every time a
 * dynamic layer (trajectory, rays, heatmap, buildings) rebuilds or the scene
 * is torn down (scene reload, performance-mode toggle, unmount). Kept in a
 * standalone module so the offline check script can verify the teardown.
 */

import * as THREE from 'three';

// Texture slots a material in this app can hold (sprites/labels use `map`;
// the others are covered so future materials don't silently leak).
const TEXTURE_SLOTS = [
  'map',
  'alphaMap',
  'emissiveMap',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
] as const;

/** Free every GPU resource held by an object tree (geometries, materials,
 *  textures, instanced attribute buffers). */
export function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();

    // InstancedMesh (heatmap cells) owns instanceMatrix / instanceColor GPU
    // buffers that geometry.dispose() does not touch.
    const instanced = o as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) instanced.dispose();

    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const mats = Array.isArray(material) ? material : material ? [material] : [];
    for (const m of mats) {
      for (const slot of TEXTURE_SLOTS) {
        const tex = (m as unknown as Record<string, THREE.Texture | null>)[slot];
        if (tex) tex.dispose();
      }
      m.dispose();
    }
  });
}

/** Remove and dispose every child of a group. */
export function clearGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    disposeObject3D(child);
  }
}
