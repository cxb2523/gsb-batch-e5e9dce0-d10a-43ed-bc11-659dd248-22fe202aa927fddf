import * as T from 'three';
import type { Entity } from '../model.ts';
import type { LoadedModel, ModelInstance } from '../resources/model-runtime.ts';
import type { RetargetAnimation } from '../resources/retarget-animation.ts';
import { assertRigBindings } from '../resources/rig-definition.ts';
import { assertAnimationBinding } from '../resources/native-animation.ts';
import { ModelMotion } from '../resources/model-motion.ts';
import { HumanoidRetarget, type HumanoidSkeleton } from './humanoid-retarget.ts';
import { retargetClipTime } from './locomotion.ts';
import { FootGrounding, type FootGroundingState, type FootSurface } from './foot-grounding.ts';
import { transitionGroundingAt } from './transition-plan.ts';
import { footPlantPlans, footPlantSamplingEntity } from './foot-plant-plan.ts';
import {
    applyFootPlants,
    captureFootAnchor,
    measureFootPlants,
    type FootAnchor,
    type FootPlantState,
} from './foot-plant.ts';
import { builtinFootPlant } from './motion-catalog.ts';
import { measureStride } from './stride-measurement.ts';

type Source = {
    /** Cache key covering every parameter that determines the sampled source bone pose. */
    key: string;
    instance: ModelInstance;
    motion: ModelMotion;
    skeleton: HumanoidSkeleton;
    /** Pose currently baked into the shared source bones; null after a reference reset or calibration burst. */
    sampleTag: string | null;
    duration: number;
};
type Binding = {
    key: string;
    source: Source;
    transfer: HumanoidRetarget;
};
type Target = {
    skeleton: HumanoidSkeleton;
    referenceKey: string;
    bindings: Map<string, Binding>;
    grounding?: FootGrounding;
    contact?: FootGroundingState;
    plants?: FootPlantState[];
};

/** Canonical JSON so equal parameter objects with a different key order resolve to one cache key. */
function canonicalJson(value: unknown): string {
    const normalize = (input: unknown): unknown => {
        if (Array.isArray(input)) return input.map(normalize);
        if (input && typeof input === 'object')
            return Object.fromEntries(
                Object.keys(input as Record<string, unknown>)
                    .sort()
                    .map((key) => [key, normalize((input as Record<string, unknown>)[key])]),
            );
        return input;
    };
    return JSON.stringify(normalize(value));
}
/**
 * Every field that changes the pose evaluated on the source skeleton: resource, animation index,
 * loop, unit calibration, orientation calibration, anatomical rig mapping, source reference pose
 * and in-place motion displacement. Timeline clocks, path locomotion, grounding, foot plants and
 * transition blending do not change the source pose, so they never split a shared source.
 */
function sourceKeyOf(data: RetargetAnimation): string {
    return canonicalJson([
        data.resourceId,
        data.index,
        data.loop,
        data.unitScale,
        data.orientation,
        data.rig,
        data.referencePose ?? null,
        data.motion ?? null,
    ]);
}
/** The target's authored default pose; changing it invalidates every calibration built against it. */
function referenceKeyOf(entity: Entity): string {
    return canonicalJson(entity.external?.defaultPose ?? {});
}
/** A source key already fixes index/loop/motion, so the resolved source time completes the sample identity. */
function sampleTagOf(sourceKey: string, localTime: number): string {
    return `${sourceKey}\u0000${localTime}`;
}

/** Scene-owned animation evaluation. Sources may be sampled sequentially, targets never share mutable joints. */
export class RetargetRuntime {
    private load: (resourceId: string) => LoadedModel;
    private sources = new Map<string, Source>();
    private targets = new Map<string, Target>();
    constructor(load: (resourceId: string) => LoadedModel) {
        this.load = load;
    }
    private source(data: RetargetAnimation, key: string) {
        let source = this.sources.get(key);
        if (source) return source;
        const model = this.load(data.resourceId),
            info = model.inspection;
        assertRigBindings(data.rig, data.referencePose, info.bones);
        assertAnimationBinding(data, info.animations, info.nodes);
        const instance = model.instantiate(),
            motion = new ModelMotion(instance),
            frame = new T.Group();
        frame.add(motion.root);
        try {
            instance.root.scale.setScalar(data.unitScale);
            instance.root.rotation.set(...data.orientation);
            const skeleton: HumanoidSkeleton = {
                frame,
                bones: instance.humanoidNodes(data.rig),
                resetReference() {
                    motion.reset();
                    instance.setDefaultPose(data.referencePose);
                },
            };
            source = {
                key,
                instance,
                motion,
                skeleton,
                sampleTag: null,
                duration: info.animations.find((a) => a.index === data.index)!.duration,
            };
            this.sources.set(key, source);
            return source;
        } catch (error) {
            instance.dispose();
            throw error;
        }
    }
    private binding(target: Target, data: RetargetAnimation): Binding {
        const key = sourceKeyOf(data),
            source = this.source(data, key);
        let binding = target.bindings.get(key);
        if (!binding) {
            // The constructor resets both skeletons to their reference poses, so the shared source
            // no longer holds its last sampled pose. Invalidate it for every target sharing this source.
            const transfer = new HumanoidRetarget(source.skeleton, target.skeleton);
            binding = { key, source, transfer };
            target.bindings.set(key, binding);
            source.sampleTag = null;
        }
        return binding;
    }
    /**
     * Resolve a binding with a target reference that matches the entity's current default pose.
     * A changed default pose invalidates the target's calibrations; rebuild them lazily.
     */
    private bind(target: Target, entity: Entity, data: RetargetAnimation): Binding {
        const referenceKey = referenceKeyOf(entity);
        if (target.referenceKey !== referenceKey) {
            this.rebuildTarget(target);
            target.referenceKey = referenceKey;
        }
        return this.binding(target, data);
    }
    /**
     * The target's default pose changed: transfers calibrated against the old target reference are
     * stale. Drop them (rebuilt lazily on the next sample/ground/stride) and invalidate the sampled
     * state of every related shared source so the next sample cannot reuse a pre-change pose. The
     * source instance itself stays cached: the target's default pose does not alter the library clip.
     */
    private rebuildTarget(target: Target) {
        for (const key of target.bindings.keys()) {
            const source = this.sources.get(key);
            if (source) source.sampleTag = null;
        }
        target.bindings.clear();
    }
    register(id: string, entity: Entity, skeleton: HumanoidSkeleton) {
        const target: Target = {
            skeleton,
            referenceKey: referenceKeyOf(entity),
            bindings: new Map(),
        };
        for (const clip of entity.clips) if (clip.retarget) this.binding(target, clip.retarget);
        if (entity.clips.some((c) => c.retarget?.grounding)) target.grounding = new FootGrounding(skeleton);
        this.targets.set(id, target);
    }
    sample(id: string, entity: Entity, time: number, phase = 0) {
        const registered = this.targets.get(id);
        if (registered) {
            registered.contact = undefined;
            registered.plants = undefined;
        }
        const clip = entity.clips.find((c) => c.action === 'retarget' && c.start <= time && time < c.end);
        if (!clip) {
            // Also reset geometry-free wrist/toe anchors. Procedural poses do not own those joints.
            this.targets.get(id)?.skeleton.resetReference();
            return false;
        }
        const target = this.targets.get(id);
        if (!target) throw Error('适配动作的目标骨架尚未准备');
        const data = clip.retarget!,
            { source, transfer } = this.bind(target, entity, data);
        // Fixed crowd phase only offsets looping clips; one-shot acting keeps its scheduled start and finish.
        const local = retargetClipTime(entity, clip, time, source.duration) + (data.loop ? phase : 0);
        const tag = sampleTagOf(source.key, local);
        if (source.sampleTag !== tag) {
            source.motion.sample(data.index, local, data.loop, data.motion);
            source.sampleTag = tag;
        }
        transfer.apply();
        return true;
    }
    ground(
        id: string,
        entity: Entity,
        time: number,
        surface: FootSurface,
        samplePose?: (entity: Entity, time: number) => void,
        phase = 0,
    ) {
        const options = transitionGroundingAt(entity, time);
        const target = this.targets.get(id);
        if (!options || !target) return;
        target.grounding ??= new FootGrounding(target.skeleton);
        const clip = entity.clips.find((c) => c.start <= time && time < c.end && c.retarget?.footPlant);
        const anchors: FootAnchor[] = [];
        if (clip && samplePose) {
            const { source } = this.bind(target, entity, clip.retarget!);
            const plans = footPlantPlans(entity, clip, time, source.duration, phase);
            const samplingEntity = footPlantSamplingEntity(entity, clip);
            try {
                for (const plan of plans) {
                    samplePose(samplingEntity, plan.anchorTime);
                    anchors.push(captureFootAnchor(target.grounding, plan));
                }
            } finally {
                if (plans.length) samplePose(entity, time);
            }
        }
        const plants = applyFootPlants(
            target.skeleton,
            anchors,
            clip?.retarget?.footPlant?.maxCorrection ?? 0,
            surface,
        );
        target.contact = target.grounding.apply(options, surface);
        if (clip) target.plants = measureFootPlants(plants);
    }
    contactState(id: string) {
        return structuredClone(this.targets.get(id)?.contact ?? null);
    }
    plantState(id: string) {
        return structuredClone(this.targets.get(id)?.plants ?? null);
    }
    estimateStride(id: string, entity: Entity, clipId: string) {
        const target = this.targets.get(id),
            clip = entity.clips.find((c) => c.id === clipId);
        if (!target || !clip?.retarget) throw Error('步幅校准需要已准备的人形适配动作');
        const profile = clip.retarget.footPlant ?? builtinFootPlant(clip);
        if (!profile) throw Error('此素材没有落脚区间，请先校准接触相位');
        const data = {
            ...clip.retarget,
            loop: true,
            motion: clip.retarget.motion ?? { mode: 'inPlace' as const, node: clip.retarget.rig.bones.hips! },
        };
        // Binding creation can temporarily reset the target, so it belongs inside the protected sampler.
        let binding: Binding | undefined;
        const duration = this.load(data.resourceId).inspection.animations.find((a) => a.index === data.index)!.duration;
        try {
            return measureStride(target.skeleton, profile, duration, (phase) => {
                binding ??= this.bind(target, entity, data);
                binding.source.motion.sample(data.index, phase * duration, true, data.motion);
                binding.transfer.apply();
            });
        } finally {
            // Calibration drives the shared source through many temporary phases without updating the
            // playback tag. Drop the tag (even on failure) so the next normal sample re-evaluates the
            // clip at its scheduled time instead of reusing a calibration-phase pose.
            if (binding) binding.source.sampleTag = null;
        }
    }
    remove(id: string) {
        this.targets.delete(id);
        // A source is reclaimed only when no remaining target binding references its cache key.
        const used = new Set([...this.targets.values()].flatMap((target) => [...target.bindings.keys()]));
        for (const [key, source] of this.sources)
            if (!used.has(key)) {
                source.instance.dispose();
                this.sources.delete(key);
            }
    }
    clear() {
        this.targets.clear();
        for (const source of this.sources.values()) source.instance.dispose();
        this.sources.clear();
    }
}
