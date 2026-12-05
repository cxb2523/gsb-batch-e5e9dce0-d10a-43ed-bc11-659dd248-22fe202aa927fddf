import * as THREE from 'three';
import { MeshAnalyzer } from '../topology/MeshAnalyzer';
import { ProceduralIK } from '../ik/ProceduralIK';
import { RiggingOptions, IKTarget, SkeletonRig } from '../types';

const ERR_NOT_INITIALIZED = '[AutoRig] Engine not initialized.';
const ERR_DISPOSED = '[AutoRig] Engine has been disposed.';
const ERR_CANCELLED = '[AutoRig] Rig request cancelled: superseded by a newer rig session.';

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  /** 0 = not bound to a rig session (e.g. INIT); >0 = belongs to that rig session */
  sessionId: number;
}

export class AutoRigger {
  private analyzer: MeshAnalyzer;
  private ikSolver: ProceduralIK;
  private worker: Worker | null = null;
  private isInitialized = false;
  private isDisposed = false;
  private msgIdCounter = 0;
  private sessionCounter = 0;
  private activeSessionId = 0;
  private pendingRequests = new Map<number, PendingRequest>();
  private activeSkeleton?: THREE.Skeleton;

  constructor(private options: RiggingOptions = {}) {
    this.analyzer = new MeshAnalyzer();
    this.ikSolver = new ProceduralIK(options.ikIterations ?? 15);
  }

  async init(): Promise<void> {
    if (this.isDisposed) throw new Error(ERR_DISPOSED);
    if (this.isInitialized) return;

    // Fallback URL resolving for both Vite and plain build output
    const workerUrl = new URL(
      // @ts-ignore
      import.meta.env ? '../worker/rigWorker.ts' : './worker/rigWorker.js',
      import.meta.url
    );
    this.worker = new Worker(workerUrl, { type: 'module' });

    this.worker.onmessage = (e) => this.handleWorkerMessage(e);
    this.worker.onerror = (e) => {
      console.error('[AutoRig] Worker error:', e);
    };

    console.log('[AutoRig] Initializing ML Engine in Worker...');

    await this.postWorkerMessage('INIT', {
      modelPath: this.options.modelPath || '/models/joint_estimator_v1.onnx'
    });

    this.isInitialized = true;
    console.log('[AutoRig] Ready.');
  }

  private handleWorkerMessage(e: MessageEvent) {
    const { type, payload, msgId } = e.data;
    const req = this.pendingRequests.get(msgId);

    if (type === 'ERROR') {
      if (req) {
        req.reject(new Error(payload));
        this.pendingRequests.delete(msgId);
      } else {
        console.error('[AutoRig] Worker error:', payload);
      }
    } else {
      if (req) {
        req.resolve(payload);
        this.pendingRequests.delete(msgId);
      }
      // Responses for cancelled/unknown requests are dropped here:
      // they never reach a caller and never touch activeSkeleton.
    }
  }

  private postWorkerMessage(type: string, payload: any, transfers: Transferable[] = [], sessionId = 0): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        reject(new Error(ERR_DISPOSED));
        return;
      }
      const msgId = ++this.msgIdCounter;
      this.pendingRequests.set(msgId, { resolve, reject, sessionId });
      this.worker.postMessage({ type, payload, msgId }, transfers);
    });
  }

  /**
   * Starts a new rig session. Any still-pending rig request from an older
   * session is rejected with a cancellation error, and its late worker
   * response will be ignored by handleWorkerMessage.
   */
  private beginRigSession(): number {
    const sessionId = ++this.sessionCounter;
    this.activeSessionId = sessionId;

    for (const [msgId, req] of this.pendingRequests) {
      if (req.sessionId > 0 && req.sessionId !== sessionId) {
        req.reject(new Error(ERR_CANCELLED));
        this.pendingRequests.delete(msgId);
      }
    }

    return sessionId;
  }

  private assertSessionActive(sessionId: number): void {
    if (this.isDisposed) throw new Error(ERR_DISPOSED);
    if (sessionId !== this.activeSessionId) throw new Error(ERR_CANCELLED);
  }

  /**
   * The worker's skin buffers must exactly match the vertex count of the
   * mesh that initiated the request. A mismatch means the response belongs
   * to a different mesh (or a faulty worker); binding it would write
   * out-of-bounds skin data into the geometry, so reject instead.
   */
  private validateSkinBuffers(
    vertexCount: number,
    indicesBuffer: ArrayBufferLike | undefined,
    weightsBuffer: ArrayBufferLike | undefined
  ): void {
    const expectedIndicesBytes = vertexCount * 4 * Uint16Array.BYTES_PER_ELEMENT;
    const expectedWeightsBytes = vertexCount * 4 * Float32Array.BYTES_PER_ELEMENT;
    const actualIndicesBytes = indicesBuffer?.byteLength ?? -1;
    const actualWeightsBytes = weightsBuffer?.byteLength ?? -1;

    if (actualIndicesBytes !== expectedIndicesBytes || actualWeightsBytes !== expectedWeightsBytes) {
      throw new Error(
        `[AutoRig] Skin buffer size mismatch for ${vertexCount} vertices: ` +
        `expected ${expectedIndicesBytes}B indices / ${expectedWeightsBytes}B weights, ` +
        `got ${Math.max(actualIndicesBytes, 0)}B / ${Math.max(actualWeightsBytes, 0)}B.`
      );
    }
  }

  /**
   * IK targets are scoped to the active skeleton: switching skeletons
   * drops targets that were aimed at the previous rig.
   */
  private setActiveSkeleton(skeleton: THREE.Skeleton): void {
    if (this.activeSkeleton !== skeleton) {
      this.ikSolver.clearTargets();
    }
    this.activeSkeleton = skeleton;
  }

  /**
   * Dual-Pipe Autonomous Auto-Rigging:
   * 1. If crossOriginIsolated & SharedArrayBuffer are available: zero-copy shared memory.
   * 2. Otherwise: zero-copy Transferable ArrayBuffers (works anywhere without COOP/COEP headers).
   *
   * Each call opens an independent session: a newer rig() call invalidates
   * older in-flight requests (they reject with a cancellation error and
   * never write to activeSkeleton).
   */
  async rig(mesh: THREE.Mesh): Promise<THREE.SkinnedMesh> {
    if (this.isDisposed) throw new Error(ERR_DISPOSED);
    if (!this.isInitialized || !this.worker) throw new Error(ERR_NOT_INITIALIZED);

    const sessionId = this.beginRigSession();

    console.log('[AutoRig] Analyzing topology & detecting joints in Worker...');

    const geometry = mesh.geometry;
    const positions = geometry.attributes.position.array as Float32Array;
    const vertexCount = positions.length / 3;

    const isSABSupported = typeof SharedArrayBuffer !== 'undefined' &&
      (typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : false);

    if (isSABSupported) {
      // Tier 1: SharedArrayBuffer Zero-Copy
      const posBuffer = new SharedArrayBuffer(positions.length * Float32Array.BYTES_PER_ELEMENT);
      new Float32Array(posBuffer).set(positions);

      const indicesBuffer = new SharedArrayBuffer(vertexCount * 4 * Uint16Array.BYTES_PER_ELEMENT);
      const weightsBuffer = new SharedArrayBuffer(vertexCount * 4 * Float32Array.BYTES_PER_ELEMENT);

      const payload = await this.postWorkerMessage('RIG', {
        mode: 'SAB',
        posBuffer,
        indicesBuffer,
        weightsBuffer,
        falloff: this.options.skinningFalloff ?? 2.0
      }, [], sessionId);

      this.assertSessionActive(sessionId);
      this.validateSkinBuffers(vertexCount, indicesBuffer, weightsBuffer);

      const rig = payload.rig as SkeletonRig;
      console.log('[AutoRig] Applying procedural skin weights (SAB mode)...');
      const skinnedMesh = this.analyzer.bindSkeletonWithWeights(
        mesh,
        rig,
        new Uint16Array(indicesBuffer),
        new Float32Array(weightsBuffer)
      );
      this.setActiveSkeleton(skinnedMesh.skeleton);
      return skinnedMesh;
    } else {
      // Tier 2: Universal Transferable ArrayBuffer Zero-Copy (No CORS/Spectre headers required)
      const posBuffer = new Float32Array(positions).buffer;
      const indicesBuffer = new ArrayBuffer(vertexCount * 4 * Uint16Array.BYTES_PER_ELEMENT);
      const weightsBuffer = new ArrayBuffer(vertexCount * 4 * Float32Array.BYTES_PER_ELEMENT);

      const payload = await this.postWorkerMessage('RIG', {
        mode: 'TRANSFERABLE',
        posBuffer,
        indicesBuffer,
        weightsBuffer,
        falloff: this.options.skinningFalloff ?? 2.0
      }, [posBuffer, indicesBuffer, weightsBuffer], sessionId);

      this.assertSessionActive(sessionId);
      // Buffers that fail validation are dropped here (never bound to geometry).
      this.validateSkinBuffers(vertexCount, payload.indicesBuffer, payload.weightsBuffer);

      const rig = payload.rig as SkeletonRig;
      const resultIndices = new Uint16Array(payload.indicesBuffer);
      const resultWeights = new Float32Array(payload.weightsBuffer);

      const skinnedMesh = this.analyzer.bindSkeletonWithWeights(mesh, rig, resultIndices, resultWeights);
      this.setActiveSkeleton(skinnedMesh.skeleton);
      return skinnedMesh;
    }
  }

  /**
   * Alias for rig(mesh) for backward compatibility.
   */
  async autoRig(mesh: THREE.Mesh): Promise<THREE.SkinnedMesh> {
    return this.rig(mesh);
  }

  animate(): void {
    // Safe no-op when no skeleton is bound; the IK solver itself skips
    // targets whose joint does not exist on the current skeleton.
    if (this.activeSkeleton) {
      this.ikSolver.solve(this.activeSkeleton);
    }
  }

  setIKTarget(target: IKTarget): void {
    this.ikSolver.addTarget(target);
  }

  /**
   * Terminates the worker, rejects every in-flight request, and clears IK
   * targets and skeleton references. Idempotent: repeated calls are no-ops.
   */
  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;

    for (const [, req] of this.pendingRequests) {
      req.reject(new Error(ERR_DISPOSED));
    }
    this.pendingRequests.clear();

    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }

    this.ikSolver.clearTargets();
    this.activeSkeleton = undefined;
    this.isInitialized = false;
  }
}

export { AutoRigger as RiggingEngine };
