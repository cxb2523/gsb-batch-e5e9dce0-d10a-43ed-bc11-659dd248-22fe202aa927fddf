import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { RetargetRuntime } from '../src/core/animation/retarget-runtime.ts';
import { humanoidJointTransform, type HumanoidSkeleton } from '../src/core/animation/humanoid-retarget.ts';
import type { RetargetAnimation } from '../src/core/resources/retarget-animation.ts';
import type { HumanBone, HumanoidRig, ModelRestPose } from '../src/core/resources/rig-definition.ts';
import type { LoadedModel, ModelInstance } from '../src/core/resources/model-runtime.ts';
import { entity, clip, type Entity } from '../src/core/model.ts';

/*
 * RetargetRuntime coverage with a self-contained model harness.
 *
 * The runtime reaches a LoadedModel only through inspection descriptors, instantiate, the root
 * transform, humanoidNodes, setDefaultPose, sampleAnimation, nodePosition and dispose. Backing those
 * with real three.js bone hierarchies lets the full HumanoidRetarget pipeline run exactly as it does
 * against an imported asset, without depending on downloaded test assets.
 */

type Tree = {
    root: T.Group;
    bones: Record<HumanBone, T.Bone>;
    rig: HumanoidRig;
    descriptors: { path: string; name: string; parent: string | null }[];
};

/** Index path convention shared with rig validation; the leading `0` stands for the model root. */
function indexPath(node: T.Object3D, root: T.Object3D): string {
    const parts: number[] = [];
    let current: T.Object3D | null = node;
    while (current && current !== root) {
        parts.unshift(current.parent!.children.indexOf(current));
        current = current.parent;
    }
    return `0/${parts.join('/')}`;
}

function buildRigTree(): Tree {
    const root = new T.Group(),
        bones = {} as Record<HumanBone, T.Bone>;
    const add = (key: HumanBone, parent: HumanBone | null, position: number[]) => {
        const node = new T.Bone();
        node.position.fromArray(position);
        (parent ? bones[parent]! : root).add(node);
        bones[key] = node;
    };
    add('hips', null, [0, 1, 0]);
    add('spine', 'hips', [0, 0.1, 0]);
    add('chest', 'spine', [0, 0.1, 0]);
    add('upperChest', 'chest', [0, 0.1, 0]);
    add('neck', 'upperChest', [0, 0.08, 0]);
    add('head', 'neck', [0, 0.2, 0]);
    add('leftShoulder', 'upperChest', [-0.06, 0.06, 0]);
    add('leftUpperArm', 'leftShoulder', [-0.18, 0.32, 0]);
    add('leftLowerArm', 'leftUpperArm', [0, -0.3, 0]);
    add('leftHand', 'leftLowerArm', [0, -0.25, 0]);
    add('rightShoulder', 'upperChest', [0.06, 0.06, 0]);
    add('rightUpperArm', 'rightShoulder', [0.18, 0.32, 0]);
    add('rightLowerArm', 'rightUpperArm', [0, -0.3, 0]);
    add('rightHand', 'rightLowerArm', [0, -0.25, 0]);
    add('leftUpperLeg', 'hips', [-0.1, 0, 0]);
    add('leftLowerLeg', 'leftUpperLeg', [0, -0.45, 0]);
    add('leftFoot', 'leftLowerLeg', [0, -0.5, 0.02]);
    add('leftToes', 'leftFoot', [0, -0.02, 0.12]);
    add('rightUpperLeg', 'hips', [0.1, 0, 0]);
    add('rightLowerLeg', 'rightUpperLeg', [0, -0.45, 0]);
    add('rightFoot', 'rightLowerLeg', [0, -0.5, 0.02]);
    add('rightToes', 'rightFoot', [0, -0.02, 0.12]);
    root.updateMatrixWorld(true);

    const rig: HumanoidRig = { version: 1, family: 'humanoid', bones: {} },
        descriptors: Tree['descriptors'] = [];
    for (const key of Object.keys(bones) as HumanBone[]) {
        const node = bones[key]!,
            path = indexPath(node, root);
        rig.bones[key] = path;
        descriptors.push({ path, name: key, parent: node.parent === root ? null : indexPath(node.parent!, root) });
    }
    return { root, bones, rig, descriptors };
}

const FIXTURE = buildRigTree(),
    FIXTURE_RIG = FIXTURE.rig,
    HIPS_PATH = FIXTURE_RIG.bones.hips!;

/** Deterministic animation driven only by normalized source phase. */
function driveMotion(bones: Record<HumanBone, T.Bone>, phase: number) {
    const swing = Math.sin(phase * Math.PI * 2);
    bones.leftUpperArm!.rotation.z = 0.35 * swing;
    bones.rightUpperArm!.rotation.z = -0.35 * swing;
    bones.leftLowerArm!.rotation.x = 0.25 * Math.max(0, swing);
    bones.rightLowerArm!.rotation.x = 0.25 * Math.max(0, -swing);
    bones.leftUpperLeg!.rotation.x = 0.3 * swing;
    bones.rightUpperLeg!.rotation.x = -0.3 * swing;
    bones.leftLowerLeg!.rotation.x = -0.4 * Math.max(0, -swing);
    bones.rightLowerLeg!.rotation.x = -0.4 * Math.max(0, swing);
    bones.hips!.position.x = 0.12 * swing;
}

class FakeSourceInstance {
    readonly root: T.Group;
    readonly tree: Tree;
    readonly sampleCalls: { index: number; time: number; loop: boolean }[] = [];
    readonly defaultPoseCalls: (ModelRestPose | undefined)[] = [];
    disposed = false;
    private bind: { node: T.Object3D; p: T.Vector3; q: T.Quaternion; s: T.Vector3 }[];
    private pathToNode = new Map<string, T.Object3D>();
    private readonly onDispose: (instance: FakeSourceInstance) => void;

    constructor(tree: Tree, onDispose: (instance: FakeSourceInstance) => void) {
        this.tree = tree;
        this.onDispose = onDispose;
        this.root = tree.root;
        for (const node of Object.values(tree.bones)) this.pathToNode.set(indexPath(node, tree.root), node);
        this.bind = Object.values(tree.bones).map((node) => ({
            node,
            p: node.position.clone(),
            q: node.quaternion.clone(),
            s: node.scale.clone(),
        }));
    }

    private reset() {
        for (const { node, p, q, s } of this.bind) {
            node.position.copy(p);
            node.quaternion.copy(q);
            node.scale.copy(s);
        }
    }
    sampleAnimation(index: number | null, time: number, loop = true) {
        if (!Number.isFinite(time) || time < 0) throw Error('invalid sample time');
        this.sampleCalls.push({ index: index ?? -1, time, loop });
        this.reset();
        if (index !== null) {
            const duration = index === 1 ? 0.8 : 1,
                at = loop ? time % duration : Math.min(time, duration);
            driveMotion(this.tree.bones, at / duration);
        }
        this.root.updateMatrixWorld(true);
    }
    setDefaultPose(pose?: ModelRestPose) {
        this.defaultPoseCalls.push(pose);
        this.reset();
        for (const [path, angles] of Object.entries(pose ?? {})) {
            const node = this.pathToNode.get(path);
            if (node) node.quaternion.multiply(new T.Quaternion().setFromEuler(new T.Euler(...angles, 'XYZ')));
        }
        this.root.updateMatrixWorld(true);
    }
    humanoidNodes(rig: HumanoidRig) {
        const result: Partial<Record<HumanBone, T.Bone>> = {};
        for (const [key, path] of Object.entries(rig.bones) as [HumanBone, string][]) {
            const node = this.pathToNode.get(path);
            if (node instanceof T.Bone) result[key] = node;
        }
        return result;
    }
    nodePosition(path: string, space: 'world' | 'instance' = 'world') {
        const node = this.pathToNode.get(path)!;
        if (space === 'world') {
            this.root.updateWorldMatrix(true, true);
            return node.getWorldPosition(new T.Vector3());
        }
        const matrix = new T.Matrix4();
        for (let current: T.Object3D | null = node; current && current !== this.root; current = current.parent) {
            if (current.matrixAutoUpdate) current.updateMatrix();
            matrix.premultiply(current.matrix);
        }
        return new T.Vector3().setFromMatrixPosition(matrix);
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.onDispose(this);
    }
}

type Harness = {
    runtime: RetargetRuntime;
    loadCalls: Map<string, number>;
    instances: FakeSourceInstance[];
    disposed: FakeSourceInstance[];
};

function createHarness(): Harness {
    const instances: FakeSourceInstance[] = [],
        disposed: FakeSourceInstance[] = [],
        loadCalls = new Map<string, number>();
    const load = (resourceId: string): LoadedModel => {
        loadCalls.set(resourceId, (loadCalls.get(resourceId) ?? 0) + 1);
        return {
            inspection: {
                bones: FIXTURE.descriptors,
                animations: [
                    { index: 0, name: 'walk', duration: 1, tracks: 24 },
                    { index: 1, name: 'run', duration: 0.8, tracks: 24 },
                ],
                nodes: FIXTURE.descriptors.map((d) => ({
                    path: d.path,
                    name: d.name,
                    parent: d.parent,
                    kind: 'bone',
                    positionAnimated: true,
                })),
                warnings: [],
                copyright: '',
            },
            instantiate: () => {
                const instance = new FakeSourceInstance(buildRigTree(), (i) => disposed.push(i));
                instances.push(instance);
                return instance as unknown as ModelInstance;
            },
            dispose: () => {},
        } as unknown as LoadedModel;
    };
    return { runtime: new RetargetRuntime(load), loadCalls, instances, disposed };
}

/** Compact target skeleton matching the established retarget precision-test layout. */
function makeTargetSkeleton(
    owner?: Entity,
    options: { size?: number; armsDown?: boolean; footMeshes?: boolean } = {},
): HumanoidSkeleton {
    const size = options.size ?? 1,
        armsDown = options.armsDown ?? false,
        frame = new T.Group(),
        bones: Partial<Record<HumanBone, T.Bone>> = {};
    const add = (key: HumanBone, parent: HumanBone | null, position: number[]) => {
        const node = new T.Bone();
        node.position.fromArray(position).multiplyScalar(size);
        (parent ? bones[parent]! : frame).add(node);
        bones[key] = node;
    };
    add('hips', null, [0, 1, 0]);
    add('spine', 'hips', [0, 0.1, 0]);
    add('head', 'spine', [0, 0.55, 0]);
    for (const side of ['left', 'right'] as const) {
        const s = side === 'left' ? 1 : -1;
        add(`${side}UpperArm`, 'spine', [s * 0.2, 0.4, 0]);
        add(`${side}LowerArm`, `${side}UpperArm`, armsDown ? [0, -0.3, 0] : [s * 0.3, 0, 0]);
        add(`${side}Hand`, `${side}LowerArm`, armsDown ? [0, -0.25, 0] : [s * 0.25, 0, 0]);
        add(`${side}UpperLeg`, 'hips', [s * 0.1, 0, 0]);
        add(`${side}LowerLeg`, `${side}UpperLeg`, [0, -0.45, 0]);
        add(`${side}Foot`, `${side}LowerLeg`, [0, -0.5, 0.02]);
    }
    if (options.footMeshes)
        for (const side of ['left', 'right'] as const) {
            const mesh = new T.Mesh(new T.BoxGeometry(0.12 * size, 0.1 * size, 0.22 * size), new T.MeshBasicMaterial());
            mesh.position.set(0, -0.02 * size, 0.05 * size);
            bones[`${side}Foot`]!.add(mesh);
        }
    const pathToNode = new Map<string, T.Object3D>();
    for (const node of Object.values(bones) as T.Bone[]) pathToNode.set(indexPath(node, frame), node);
    const reference = Object.values(bones).map((node) => ({
        node,
        p: node.position.clone(),
        q: node.quaternion.clone(),
        s: node.scale.clone(),
    }));
    return {
        frame,
        bones,
        resetReference() {
            for (const { node, p, q, s } of reference) {
                node.position.copy(p);
                node.quaternion.copy(q);
                node.scale.copy(s);
            }
            const pose = owner?.external?.defaultPose;
            if (pose)
                for (const [path, angles] of Object.entries(pose)) {
                    const node = pathToNode.get(path);
                    if (node) node.quaternion.multiply(new T.Quaternion().setFromEuler(new T.Euler(...angles, 'XYZ')));
                }
        },
    };
}

function makeEntity(
    id: string,
    overrides: {
        data?: Partial<RetargetAnimation>;
        defaultPose?: ModelRestPose;
        footPlant?: boolean;
        clipStart?: number;
        clipEnd?: number;
    } = {},
): { entity: Entity; clip: ReturnType<typeof clip>; data: RetargetAnimation } {
    const e = entity('actor', 'external-model', `角色 ${id}`);
    e.id = id;
    const data: RetargetAnimation = {
        resourceId: 'lib-human',
        index: 0,
        loop: true,
        unitScale: 1,
        orientation: [0, 0, 0],
        rig: FIXTURE_RIG,
        ...overrides.data,
    };
    if (overrides.footPlant)
        data.footPlant = { mode: 'stance', left: [0.1, 0.9], right: [0.1, 0.9], fade: 0.05, maxCorrection: 0.1 };
    const c = clip('wave', overrides.clipStart ?? 0, overrides.clipEnd ?? 2);
    c.action = 'retarget';
    c.retarget = data;
    e.clips = [c];
    e.external = {
        resourceId: 'lib-human',
        appearance: 'original',
        unitScale: 1,
        orientation: [0, 0, 0],
        rig: FIXTURE_RIG,
        ...(overrides.defaultPose ? { defaultPose: overrides.defaultPose } : {}),
    };
    return { entity: e, clip: c, data };
}

const directionIn = (frame: T.Object3D, bones: Record<HumanBone, T.Bone>, a: HumanBone, b: HumanBone) =>
    humanoidJointTransform(bones[a]!, frame)
        .position.sub(humanoidJointTransform(bones[b]!, frame).position)
        .normalize();
const direction = (skeleton: HumanoidSkeleton, a: HumanBone, b: HumanBone) =>
    directionIn(skeleton.frame, skeleton.bones as Record<HumanBone, T.Bone>, a, b);
const closeDirection = (a: T.Vector3, b: T.Vector3) =>
    assert.ok(a.distanceTo(b) < 1e-6, `direction ${a.toArray()} != ${b.toArray()}`);

function assertRetargetMatchesSource(instance: FakeSourceInstance, target: HumanoidSkeleton) {
    for (const [a, b] of [
        ['leftUpperArm', 'leftLowerArm'],
        ['leftLowerArm', 'leftHand'],
        ['rightUpperArm', 'rightLowerArm'],
        ['rightLowerArm', 'rightHand'],
        ['leftUpperLeg', 'leftLowerLeg'],
        ['leftLowerLeg', 'leftFoot'],
        ['rightUpperLeg', 'rightLowerLeg'],
        ['rightLowerLeg', 'rightFoot'],
    ] as [HumanBone, HumanBone][])
        closeDirection(directionIn(instance.root, instance.tree.bones, a, b), direction(target, a, b));
}

test('shared sources: one instance per pose-determining key, reused across targets and clips', () => {
    const h = createHarness(),
        a = makeEntity('A'),
        b = makeEntity('B'),
        skA = makeTargetSkeleton(a.entity),
        skB = makeTargetSkeleton(b.entity, { size: 1.5, armsDown: true });
    h.runtime.register('A', a.entity, skA);
    h.runtime.register('B', b.entity, skB);
    assert.equal(h.instances.length, 1, 'two targets must share one source instance');
    assert.equal(h.loadCalls.get('lib-human'), 1, 'the resource is loaded once for the shared source');

    assert.equal(h.runtime.sample('A', a.entity, 0.25), true);
    const callsAfterA = h.instances[0]!.sampleCalls.length;
    // B resolves the same key and same source time: the cached source pose is reused, not re-sampled.
    assert.equal(h.runtime.sample('B', b.entity, 0.25), true);
    assert.equal(h.instances[0]!.sampleCalls.length, callsAfterA, 'a shared sampled source must be reused');
    assertRetargetMatchesSource(h.instances[0]!, skA);
    assertRetargetMatchesSource(h.instances[0]!, skB);

    // Seeking elsewhere re-samples the shared instance; no second instance appears.
    h.runtime.sample('A', a.entity, 0.7);
    assert.ok(h.instances[0]!.sampleCalls.length > callsAfterA);

    // A second clip with identical parameters on the same entity shares the key too.
    const c = makeEntity('C'),
        secondClip = clip('wave', 3, 5);
    secondClip.action = 'retarget';
    secondClip.retarget = structuredClone(c.data);
    c.entity.clips.push(secondClip);
    const skC = makeTargetSkeleton(c.entity, { size: 0.8 });
    h.runtime.register('C', c.entity, skC);
    assert.equal(h.instances.length, 1, 'same key across clips/entities must not instantiate again');
    assert.equal(h.runtime.sample('C', c.entity, 3.5), true);
    assertRetargetMatchesSource(h.instances[0]!, skC);

    // Every field that can change the source pose splits the cache; unrelated data does not.
    const trimmedRig: HumanoidRig = {
        version: 1,
        family: 'humanoid',
        bones: Object.fromEntries(
            Object.entries(FIXTURE_RIG.bones).filter(([key]) => key !== 'leftToes' && key !== 'rightToes'),
        ) as HumanoidRig['bones'],
    };
    const variants: { id: string; patch: Partial<RetargetAnimation> }[] = [
        { id: 'resource', patch: { resourceId: 'lib-other' } },
        { id: 'index', patch: { index: 1 } },
        { id: 'loop', patch: { loop: false } },
        { id: 'scale', patch: { unitScale: 1.25 } },
        { id: 'orientation', patch: { orientation: [0.1, 0.2, 0.3] } },
        { id: 'rig', patch: { rig: trimmedRig } },
        { id: 'referencePose', patch: { referencePose: { [HIPS_PATH]: [0, 0, 0.2] } } },
        { id: 'motion', patch: { motion: { mode: 'inPlace', node: HIPS_PATH } } },
    ];
    variants.forEach((variant, index) => {
        const e = makeEntity(`V-${variant.id}`, { data: variant.patch });
        h.runtime.register(`V-${variant.id}`, e.entity, makeTargetSkeleton(e.entity));
        assert.equal(h.instances.length, 2 + index, `variant ${variant.id} must get its own source instance`);
        assert.equal(h.runtime.sample(`V-${variant.id}`, e.entity, 0.2), true);
    });

    // Equal parameter objects with a different key insertion order still share one source.
    const reorderedRig: HumanoidRig = {
        version: 1,
        family: 'humanoid',
        bones: Object.fromEntries(Object.entries(FIXTURE_RIG.bones).reverse()) as HumanoidRig['bones'],
    };
    const eReorder = makeEntity('V-reorder', { data: { rig: reorderedRig } });
    h.runtime.register('V-reorder', eReorder.entity, makeTargetSkeleton(eReorder.entity));
    assert.equal(h.instances.length, 1 + variants.length, 'key order must not split an equal source');
});

test('default pose change rebuilds target bindings and invalidates the shared sampled state', () => {
    const h = createHarness(),
        a = makeEntity('A'),
        skA = makeTargetSkeleton(a.entity);
    // A leaf bone with no alignment swing: its authored default rotation survives into the calibrated
    // target reference and therefore into every retargeted frame.
    const handPath = indexPath(skA.bones.leftHand!, skA.frame),
        poseAt = (roll: number): ModelRestPose => ({ [handPath]: [0, 0, roll] });
    a.entity.external!.defaultPose = poseAt(0);
    const reset = { calls: 0 },
        originalReset = skA.resetReference.bind(skA);
    skA.resetReference = () => {
        reset.calls++;
        originalReset();
    };
    h.runtime.register('A', a.entity, skA);

    h.runtime.sample('A', a.entity, 0.25);
    const source = h.instances[0]!,
        callsAtFirstSample = source.sampleCalls.length,
        qBefore = humanoidJointTransform(skA.bones.leftHand!, skA.frame).rotation.clone();

    // The character's authored default pose changes in place; the entity and registration stay put.
    a.entity.external!.defaultPose = poseAt(0.5);
    h.runtime.sample('A', a.entity, 0.25);
    assert.ok(
        source.sampleCalls.length > callsAtFirstSample,
        'post-change sample must re-evaluate the source instead of reusing its old sampled tag',
    );
    assert.ok(reset.calls >= 3, 'a rebuilt binding must recalibrate the target skeleton');
    const qAfter = humanoidJointTransform(skA.bones.leftHand!, skA.frame).rotation.clone();
    assert.ok(
        qBefore.angleTo(qAfter) > 0.2,
        `output must reflect the new default pose (angle ${qBefore.angleTo(qAfter)})`,
    );

    // The source instance itself stays cached: it is the library clip, not the actor's pose.
    assert.equal(source.disposed, false);
    assert.equal(h.instances.length, 1, 'a default-pose change must not rebuild source instances');

    h.runtime.sample('A', a.entity, 0.6);
    assertRetargetMatchesSource(source, skA);

    // Another target sharing the source keeps working after A's recalibration.
    const b = makeEntity('B'),
        skB = makeTargetSkeleton(b.entity, { size: 1.2 });
    h.runtime.register('B', b.entity, skB);
    h.runtime.sample('B', b.entity, 0.25);
    assert.equal(h.instances.length, 1);
    assertRetargetMatchesSource(source, skB);
});

test('default pose changes invalidate every source a target referenced, not only the active clip', () => {
    const h = createHarness(),
        e = makeEntity('A');
    // Two retarget clips backed by distinct source keys, scheduled back-to-back.
    const second = clip('wave', 2, 4);
    second.action = 'retarget';
    second.retarget = { ...structuredClone(e.data), index: 1 };
    e.entity.clips.push(second);
    const skeleton = makeTargetSkeleton(e.entity);
    h.runtime.register('A', e.entity, skeleton);
    assert.equal(h.instances.length, 2, 'distinct clips own distinct sources');
    const [clipSource, secondSource] = h.instances;

    h.runtime.sample('A', e.entity, 0.5);
    h.runtime.sample('A', e.entity, 2.5);
    const clipCalls = clipSource!.sampleCalls.length,
        secondCalls = secondSource!.sampleCalls.length;

    e.entity.external!.defaultPose = { [indexPath(skeleton.bones.leftHand!, skeleton.frame)]: [0, 0, 0.4] };
    h.runtime.sample('A', e.entity, 2.5);
    assert.equal(h.instances.length, 2, 'the shared sources stay cached through the rebuild');
    assert.ok(
        secondSource!.sampleCalls.length > secondCalls,
        'the active clip source must be re-sampled after the target recalibration',
    );
    // The inactive clip's source is already invalidated, so its next sample cannot reuse a pose baked
    // against the old target reference either.
    h.runtime.sample('A', e.entity, 0.5);
    assert.ok(
        clipSource!.sampleCalls.length > clipCalls,
        'every related source tag must be dropped when the target reference changes',
    );
});

test('removing a target reclaims only sources no remaining target binding references', () => {
    const h = createHarness(),
        a = makeEntity('A'),
        b = makeEntity('B'),
        skA = makeTargetSkeleton(a.entity),
        skB = makeTargetSkeleton(b.entity, { size: 1.3 });
    h.runtime.register('A', a.entity, skA);
    h.runtime.register('B', b.entity, skB);
    const shared = h.instances[0]!;
    assert.equal(h.instances.length, 1);

    h.runtime.remove('A');
    assert.equal(shared.disposed, false, 'a shared source must stay alive while B still binds it');
    assert.equal(h.disposed.length, 0);
    assert.equal(h.runtime.sample('B', b.entity, 0.3), true);
    assertRetargetMatchesSource(shared, skB);

    h.runtime.remove('B');
    assert.equal(shared.disposed, true, 'the last referencing target removal releases the source');
    assert.deepEqual(h.disposed, [shared]);

    // A private source is reclaimed with its only target.
    const c = makeEntity('C', { data: { index: 1 } }),
        skC = makeTargetSkeleton(c.entity);
    h.runtime.register('C', c.entity, skC);
    assert.equal(h.instances.length, 2);
    const privateSource = h.instances[1]!;
    h.runtime.remove('C');
    assert.equal(privateSource.disposed, true);
    assert.ok(h.disposed.includes(privateSource));
});

test('clear releases every source instance and leaves the runtime usable', () => {
    const h = createHarness(),
        a = makeEntity('A'),
        b = makeEntity('B', { data: { index: 1 } });
    h.runtime.register('A', a.entity, makeTargetSkeleton(a.entity));
    h.runtime.register('B', b.entity, makeTargetSkeleton(b.entity));
    assert.equal(h.instances.length, 2);
    const all = [...h.instances];

    h.runtime.clear();
    for (const instance of all) assert.equal(instance.disposed, true, 'clear must dispose every source instance');
    assert.deepEqual(h.disposed, all);

    const c = makeEntity('C');
    h.runtime.register('C', c.entity, makeTargetSkeleton(c.entity));
    assert.equal(h.instances.length, 3);
    assert.equal(h.instances[2]!.disposed, false);
    assert.equal(h.runtime.sample('C', c.entity, 0.2), true);
});

test('stride calibration invalidates the shared source sampling it temporarily drove', () => {
    const h = createHarness();
    // Loop plus an explicit in-place hips motion makes the stride-normalized key identical to normal
    // playback, so calibration temporarily drives the very same shared source instance.
    const a = makeEntity('A', {
        footPlant: true,
        data: { loop: true, motion: { mode: 'inPlace', node: HIPS_PATH } },
    });
    const skA = makeTargetSkeleton(a.entity, { footMeshes: true });
    h.runtime.register('A', a.entity, skA);
    const source = h.instances[0]!;

    h.runtime.sample('A', a.entity, 0.25);
    const normalCalls = source.sampleCalls.length,
        normalTarget = Object.values(skA.bones).flatMap((node) => [
            ...node.position.toArray(),
            ...node.quaternion.toArray(),
        ]);

    const estimate = h.runtime.estimateStride('A', a.entity, a.clip.id);
    assert.ok(estimate && Number.isFinite(estimate.sourceDuration), 'stride calibration returns a fit');
    assert.ok(source.sampleCalls.length > normalCalls + 10, 'calibration must sample the shared source');

    // Calibration leaves the source bones at a stride phase. Re-sampling the same normal time must
    // re-evaluate the clip rather than reuse the calibration-time cached tag.
    h.runtime.sample('A', a.entity, 0.25);
    assert.ok(source.sampleCalls.length > normalCalls + 10);
    const restoredTarget = Object.values(skA.bones).flatMap((node) => [
        ...node.position.toArray(),
        ...node.quaternion.toArray(),
    ]);
    assert.deepEqual(restoredTarget, normalTarget, 'normal playback must be identical after calibration');
    assertRetargetMatchesSource(source, skA);

    h.runtime.sample('A', a.entity, 0.6);
    assertRetargetMatchesSource(source, skA);
});

test('stride calibration on a one-shot clip uses an isolated normalized source key', () => {
    const h = createHarness(),
        a = makeEntity('A', { footPlant: true, data: { loop: false } }),
        skA = makeTargetSkeleton(a.entity, { footMeshes: true });
    h.runtime.register('A', a.entity, skA);
    const normalSource = h.instances[0]!;
    h.runtime.sample('A', a.entity, 0.25);
    const callsBefore = normalSource.sampleCalls.length,
        normalTarget = Object.values(skA.bones).flatMap((node) => [
            ...node.position.toArray(),
            ...node.quaternion.toArray(),
        ]);

    h.runtime.estimateStride('A', a.entity, a.clip.id);
    // Stride forces loop plus the default in-place motion, so it normalizes to its own source key.
    assert.equal(h.instances.length, 2, 'normalized stride parameters must not poison the playback source');
    const strideSource = h.instances[1]!;
    assert.ok(strideSource.sampleCalls.length > 10);
    assert.equal(normalSource.sampleCalls.length, callsBefore, 'playback source must not be touched by calibration');

    h.runtime.sample('A', a.entity, 0.25);
    const restoredTarget = Object.values(skA.bones).flatMap((node) => [
        ...node.position.toArray(),
        ...node.quaternion.toArray(),
    ]);
    assert.deepEqual(restoredTarget, normalTarget);
    assertRetargetMatchesSource(normalSource, skA);

    h.runtime.remove('A');
    assert.equal(normalSource.disposed, true, 'removal reclaims the playback source');
    assert.equal(strideSource.disposed, true, 'removal reclaims the calibration-only source too');
});

test('stride calibration after a default pose change recalibrates the target binding first', () => {
    const h = createHarness(),
        a = makeEntity('A', { footPlant: true, data: { loop: true, motion: { mode: 'inPlace', node: HIPS_PATH } } }),
        skA = makeTargetSkeleton(a.entity, { footMeshes: true });
    h.runtime.register('A', a.entity, skA);
    h.runtime.sample('A', a.entity, 0.25);
    const reset = { calls: 0 },
        originalReset = skA.resetReference.bind(skA);
    skA.resetReference = () => {
        reset.calls++;
        originalReset();
    };

    // Change the authored default pose, then enter through stride calibration without sampling first.
    // A binding calibrated against the old default pose would measure feet with a stale reference.
    a.entity.external!.defaultPose = { [indexPath(skA.bones.leftHand!, skA.frame)]: [0, 0, 0.4] };
    h.runtime.estimateStride('A', a.entity, a.clip.id);
    assert.ok(reset.calls >= 2, 'stride calibration must rebuild the binding against the new default pose');

    // Playback afterwards runs through a correctly calibrated binding.
    h.runtime.sample('A', a.entity, 0.25);
    assertRetargetMatchesSource(h.instances[0]!, skA);
});

test('shared sources keep retargeted output stable across large scene coordinates', () => {
    const h = createHarness(),
        a = makeEntity('A'),
        b = makeEntity('B'),
        skA = makeTargetSkeleton(a.entity, { size: 1.6, armsDown: true }),
        skB = makeTargetSkeleton(b.entity, { size: 0.7 });
    h.runtime.register('A', a.entity, skA);
    h.runtime.register('B', b.entity, skB);
    h.runtime.sample('A', a.entity, 0.4);
    const first = Object.values(skA.bones).flatMap((node) => [
        ...node.position.toArray(),
        ...node.quaternion.toArray(),
    ]);
    // World placement of the target frame must not leak into the cached shared source pose.
    skA.frame.position.set(1e12, 5e11, -1e12);
    skA.frame.rotation.y = 1.5;
    skA.frame.scale.set(2, 4, 3);
    h.runtime.sample('B', b.entity, 0.8);
    h.runtime.sample('A', a.entity, 0.4);
    assert.deepEqual(
        Object.values(skA.bones).flatMap((node) => [...node.position.toArray(), ...node.quaternion.toArray()]),
        first,
        'retargeted local pose must not depend on prior target placement',
    );
    assertRetargetMatchesSource(h.instances[0]!, skA);
});
