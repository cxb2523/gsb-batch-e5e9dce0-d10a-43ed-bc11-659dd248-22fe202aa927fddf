import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { AutoRigger } from '../src/core/AutoRigger';
import { JointType, SkeletonRig } from '../src/types';

/**
 * A mock Worker whose RIG responses are triggered manually by the test,
 * so out-of-order and late replies can be simulated deterministically.
 */
class ControllableMockWorker {
  static instances: ControllableMockWorker[] = [];

  onmessage: any;
  onerror: any;
  terminated = false;
  rigRequests: any[] = [];

  constructor() {
    ControllableMockWorker.instances.push(this);
  }

  postMessage(data: any) {
    if (data.type === 'INIT') {
      setTimeout(() => {
        if (this.onmessage) this.onmessage({ data: { type: 'INIT_DONE', msgId: data.msgId } });
      }, 0);
    } else if (data.type === 'RIG') {
      this.rigRequests.push(data);
    }
  }

  terminate() {
    this.terminated = true;
  }

  /** Respond to the n-th RIG request (TRANSFERABLE style: buffers echoed back). */
  respondRig(index: number, payloadOverrides: Record<string, any> = {}) {
    const req = this.rigRequests[index];
    if (!req) throw new Error(`No RIG request at index ${index}`);
    if (this.onmessage) {
      this.onmessage({
        data: {
          type: 'RIG_DONE',
          msgId: req.msgId,
          payload: {
            rig: makeRig(),
            indicesBuffer: req.payload.indicesBuffer,
            weightsBuffer: req.payload.weightsBuffer,
            ...payloadOverrides
          }
        }
      });
    }
  }

  /** Respond to the n-th RIG request (SAB style: only the rig is returned). */
  respondRigSAB(index: number) {
    const req = this.rigRequests[index];
    if (!req) throw new Error(`No RIG request at index ${index}`);
    if (this.onmessage) {
      this.onmessage({
        data: { type: 'RIG_DONE', msgId: req.msgId, payload: { rig: makeRig() } }
      });
    }
  }
}

function makeRig(): SkeletonRig {
  return {
    joints: {
      [JointType.Hips]: { type: JointType.Hips, position: { x: 0, y: 0, z: 0 }, confidence: 1 },
      [JointType.Spine]: { type: JointType.Spine, position: { x: 0, y: 1, z: 0 }, confidence: 1 }
    },
    hierarchy: {
      [JointType.Hips]: [JointType.Spine],
      [JointType.Spine]: []
    }
  } as SkeletonRig;
}

function makeMesh(vertexCount: number): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    positions[i * 3 + 0] = i;
    positions[i * 3 + 1] = i * 2;
    positions[i * 3 + 2] = i * 3;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
}

function lastWorker(): ControllableMockWorker {
  return ControllableMockWorker.instances[ControllableMockWorker.instances.length - 1];
}

describe('AutoRigger sessions, IK scoping and disposal', () => {
  beforeEach(() => {
    ControllableMockWorker.instances = [];
    // @ts-ignore
    global.Worker = ControllableMockWorker;
  });

  afterEach(() => {
    // @ts-ignore
    delete global.crossOriginIsolated;
  });

  it('rejects the earlier request when a newer rig call supersedes it, and ignores its late reply', async () => {
    const engine = new AutoRigger();
    await engine.init();
    const worker = lastWorker();

    const meshA = makeMesh(2);
    const meshB = makeMesh(5);

    const pA = engine.rig(meshA);
    const cancelledA = expect(pA).rejects.toThrow(/cancelled/i);

    // A newer rig call on the same instance invalidates the first one
    const pB = engine.rig(meshB);
    await cancelledA;

    // Worker replies out of order: B (the newer request) resolves first
    worker.respondRig(1);
    const skinnedB = await pB;
    expect(skinnedB).toBeInstanceOf(THREE.SkinnedMesh);
    expect((engine as any).activeSkeleton).toBe(skinnedB.skeleton);

    // The stale reply for A arrives late and must not touch activeSkeleton
    worker.respondRig(0);
    expect((engine as any).activeSkeleton).toBe(skinnedB.skeleton);
  });

  it('applies the same session rules on the SharedArrayBuffer path', async () => {
    // @ts-ignore
    global.crossOriginIsolated = true;
    expect(typeof SharedArrayBuffer).not.toBe('undefined');

    const engine = new AutoRigger();
    await engine.init();
    const worker = lastWorker();

    const pA = engine.rig(makeMesh(2));
    const cancelledA = expect(pA).rejects.toThrow(/cancelled/i);
    const pB = engine.rig(makeMesh(4));
    await cancelledA;

    worker.respondRigSAB(1);
    const skinnedB = await pB;
    expect(skinnedB).toBeInstanceOf(THREE.SkinnedMesh);
    expect(skinnedB.geometry.getAttribute('skinIndex')).toBeDefined();
    expect(skinnedB.geometry.getAttribute('skinIndex').count).toBe(4);
    expect((engine as any).activeSkeleton).toBe(skinnedB.skeleton);

    // Late SAB reply for the cancelled session is ignored
    worker.respondRigSAB(0);
    expect((engine as any).activeSkeleton).toBe(skinnedB.skeleton);
  });

  it('rejects when the worker returns skin buffers that do not match the request vertex count', async () => {
    const engine = new AutoRigger();
    await engine.init();
    const worker = lastWorker();

    const mesh = makeMesh(3);
    const p = engine.rig(mesh);

    // Worker answers with buffers sized for a different mesh
    worker.respondRig(0, {
      indicesBuffer: new ArrayBuffer(2 * 4 * Uint16Array.BYTES_PER_ELEMENT),
      weightsBuffer: new ArrayBuffer(2 * 4 * Float32Array.BYTES_PER_ELEMENT)
    });

    await expect(p).rejects.toThrow(/mismatch/i);
    // The mismatched data must never be written into any geometry
    expect(mesh.geometry.getAttribute('skinIndex')).toBeUndefined();
    expect(mesh.geometry.getAttribute('skinWeight')).toBeUndefined();
    expect((engine as any).activeSkeleton).toBeUndefined();
  });

  it('rejects when the worker omits skin buffers entirely', async () => {
    const engine = new AutoRigger();
    await engine.init();
    const worker = lastWorker();

    const mesh = makeMesh(2);
    const p = engine.rig(mesh);
    worker.respondRig(0, { indicesBuffer: undefined, weightsBuffer: undefined });

    await expect(p).rejects.toThrow(/mismatch/i);
    expect(mesh.geometry.getAttribute('skinIndex')).toBeUndefined();
  });

  it('clears IK targets when the active skeleton switches to a newly rigged mesh', async () => {
    const engine = new AutoRigger();
    await engine.init();
    const worker = lastWorker();

    const pA = engine.rig(makeMesh(2));
    worker.respondRig(0);
    await pA;

    engine.setIKTarget({ joint: JointType.Spine, position: new THREE.Vector3(1, 1, 0), influence: 1 });
    expect((engine as any).ikSolver.targets.size).toBe(1);

    const pB = engine.rig(makeMesh(3));
    worker.respondRig(1);
    await pB;

    // Targets aimed at the old skeleton must not leak onto the new one
    expect((engine as any).ikSolver.targets.size).toBe(0);
    expect(() => engine.animate()).not.toThrow();
  });

  it('animate() is a safe no-op without a skeleton or when the target joint is missing', async () => {
    const engine = new AutoRigger();

    // No skeleton at all
    expect(() => engine.animate()).not.toThrow();

    await engine.init();
    const worker = lastWorker();
    const p = engine.rig(makeMesh(2));
    worker.respondRig(0);
    await p;

    // Target a joint that does not exist on the rigged skeleton
    engine.setIKTarget({ joint: JointType.LeftHand, position: new THREE.Vector3(0, 2, 0), influence: 1 });
    expect(() => engine.animate()).not.toThrow();
  });

  it('dispose() terminates the worker, rejects pending requests, and is idempotent', async () => {
    const engine = new AutoRigger();
    await engine.init();
    const worker = lastWorker();

    const p = engine.rig(makeMesh(2));
    const pending = expect(p).rejects.toThrow(/disposed/i);

    engine.dispose();
    await pending;

    expect(worker.terminated).toBe(true);
    expect((engine as any).activeSkeleton).toBeUndefined();
    expect((engine as any).pendingRequests.size).toBe(0);

    // Idempotent: a second dispose is a no-op and does not throw
    expect(() => engine.dispose()).not.toThrow();

    // The engine stays unusable after disposal
    await expect(engine.rig(makeMesh(2))).rejects.toThrow(/disposed/i);
    expect(() => engine.animate()).not.toThrow();
    expect(() => engine.setIKTarget({
      joint: JointType.Hips,
      position: new THREE.Vector3(),
      influence: 1
    })).not.toThrow();
  });

  it('still resolves a single rig exactly once and binds skin attributes', async () => {
    const engine = new AutoRigger();
    await engine.init();
    const worker = lastWorker();

    const mesh = makeMesh(6);
    const p = engine.rig(mesh);
    worker.respondRig(0);
    const skinned = await p;

    expect(skinned).toBeInstanceOf(THREE.SkinnedMesh);
    expect(skinned.geometry.getAttribute('skinIndex').count).toBe(6);
    expect(skinned.geometry.getAttribute('skinWeight').count).toBe(6);
    expect((engine as any).activeSkeleton).toBe(skinned.skeleton);
  });
});
