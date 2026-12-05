import { describe, test, expect } from 'bun:test';
import { f32 } from 'murow/core/binary-codec';
import { defineComponent, World, type Entity } from 'murow/ecs';
import { networked } from '../../components/sync-spec';
import { LagCompensation } from './lag-compensation';

const Position = defineComponent('Position', {
    schema: { x: f32, y: f32 },
    sync: networked({ rate: 'every-tick', interest: 'global', interp: 'lerp' }),
});

const Velocity = defineComponent('Velocity', {
    schema: { vx: f32, vy: f32 },
    sync: networked({ rate: 'every-tick', interest: 'global', interp: 'lerp' }),
});

function makeWorld(maxEntities = 64): World {
    return new World({ maxEntities, components: [Position, Velocity] });
}

/** Write a component field directly and mark it dirty, like a real system would. */
function setPos(world: World, e: Entity, x: number, y: number): void {
    const p = world.fields(Position);
    p.x[e] = x;
    p.y[e] = y;
    world.markDirty(e, Position.__worldIndex!);
}

describe('LagCompensation', () => {
    test('rewinds to the requested tick and restores afterwards', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        const T = 8;
        for (let t = 1; t <= T; t++) {
            setPos(world, e, t, t * 10);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        // Inside the rewind, the entity reads the historical state...
        const seen = plugin.rewind(3, () => ({ ...world.get(e, Position) }));
        expect(seen.x).toBe(3);
        expect(seen.y).toBe(30);

        // ...and the live state is restored once the callback returns.
        const live = world.get(e, Position);
        expect(live.x).toBe(T);
        expect(live.y).toBe(T * 10);
    });

    test('restores every tweaked component', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });
        world.add(e, Velocity, { vx: 1, vy: 1 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position, Velocity] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 6; t++) {
            setPos(world, e, t, t);
            const v = world.fields(Velocity);
            v.vx[e] = t * 2;
            v.vy[e] = t * 3;
            world.markDirty(e, Velocity.__worldIndex!);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        const inside = plugin.rewind(4, () => ({
            p: { ...world.get(e, Position) },
            v: { ...world.get(e, Velocity) },
        }));
        expect(inside.p.x).toBe(4);
        expect(inside.v.vx).toBe(8);
        expect(inside.v.vy).toBe(12);

        const p = world.get(e, Position);
        const v = world.get(e, Velocity);
        expect(p.x).toBe(6);
        expect(v.vx).toBe(12);
    });

    test('picks the nearest record when the exact tick is unavailable', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 5; t++) {
            setPos(world, e, t * 100, 0);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        // Tick 2 is behind the history window only if it was pruned; with a
        // 500ms window nothing is pruned here, so query a tick that exists.
        const exact = plugin.rewind(2, () => world.get(e, Position).x);
        expect(exact).toBe(200);

        // Out-of-range tick clamps to the nearest retained record rather than
        // throwing, and still restores afterwards.
        const nearest = plugin.rewind(999, () => world.get(e, Position).x);
        expect(nearest).toBe(500);
        expect(world.get(e, Position).x).toBe(500);
    });

    test('falls back to recording all entities when nothing is dirty', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });
        world.clearAllDirty();

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 4; t++) {
            const p = world.fields(Position);
            p.x[e] = t * 7; // direct write, deliberately no markDirty
            p.y[e] = 0;
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        const v = plugin.rewind(2, () => world.get(e, Position).x);
        expect(v).toBe(14);
        expect(world.get(e, Position).x).toBe(28);
    });

    test('is a pass-through when nothing has been recorded', () => {
        const world = makeWorld();
        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        let ran = false;
        const out = plugin.rewind(3, () => {
            ran = true;
            return 42;
        });
        expect(ran).toBe(true);
        expect(out).toBe(42);
    });
});

/** Run `t` recorded ticks where every tracked entity is moved and marked dirty. */
function driveTicks(
    plugin: LagCompensation,
    world: World,
    entities: Entity[],
    ticks: number,
    value: (t: number, e: Entity, index: number) => [number, number],
): void {
    for (let t = 1; t <= ticks; t++) {
        entities.forEach((e, i) => {
            const [x, y] = value(t, e, i);
            setPos(world, e, x, y);
        });
        plugin.onTick(world, 1 / 20);
        world.clearAllDirty();
    }
}

/** Read the packed entry eids stored in the record for `tick` (white-box). */
function recordedEids(plugin: LagCompensation, tick: number): number[] {
    const ring = (plugin as any).ring as {
        size: number;
        slotAt(i: number): number;
        get(slot: number): { tick: number; dv: DataView };
    };
    // This helper is only used with a single [Position] component, so each
    // entry is eid u32 + one mask word + the two f32 fields.
    const entryStride = 4 + 4 + Position.size;
    for (let i = 0; i < ring.size; i++) {
        const rec = ring.get(ring.slotAt(i));
        if (rec.tick !== tick) continue;
        const count = rec.dv.getUint32(4, true);
        const eids: number[] = [];
        let off = 8;
        for (let k = 0; k < count; k++) {
            eids.push(rec.dv.getUint32(off, true));
            off += entryStride;
        }
        return eids;
    }
    return [];
}

describe('LagCompensation liveness consistency', () => {
    test('restores the live state when the rewind callback throws', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        driveTicks(plugin, world, [e], 5, (t) => [t * 10, t]);
        expect(world.get(e, Position).x).toBe(50);

        expect(() =>
            plugin.rewind(3, () => {
                // Hit resolution may touch the live arrays while rewound.
                const p = world.fields(Position);
                p.x[e] = 9999;
                p.y[e] = 9999;
                throw new Error('hit resolution failed');
            }),
        ).toThrow('hit resolution failed');

        // The exception must not skip the restore: the pre-rewind live values
        // are back, including the direct mutation made inside the callback.
        const live = world.get(e, Position);
        expect(live.x).toBe(50);
        expect(live.y).toBe(5);
    });

    test('restores state after a throwing callback with multiple components', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });
        world.add(e, Velocity, { vx: 0, vy: 0 });

        const plugin = new LagCompensation({
            tickRate: 20,
            historyMs: 500,
            components: [Position, Velocity],
        });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 4; t++) {
            setPos(world, e, t, t * 2);
            const v = world.fields(Velocity);
            v.vx[e] = t * 3;
            v.vy[e] = t * 4;
            world.markDirty(e, Velocity.__worldIndex!);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        expect(() =>
            plugin.rewind(2, () => {
                throw new Error('boom');
            }),
        ).toThrow('boom');

        const p = world.get(e, Position);
        const v = world.get(e, Velocity);
        expect(p.x).toBe(4);
        expect(p.y).toBe(8);
        expect(v.vx).toBe(12);
        expect(v.vy).toBe(16);
    });

    test('does not write back fields of an entity destroyed before rewind', () => {
        const world = makeWorld(64);
        const a = world.spawn();
        world.add(a, Position, { x: 0, y: 0 });
        const b = world.spawn();
        world.add(b, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        driveTicks(plugin, world, [a, b], 6, (t, _e, i) =>
            i === 0 ? [t, t * 10] : [t * 100, t * 1000],
        );

        // The dirty union for a tick is written completely: both living
        // entities are present in the tick-3 record, in bitmap order.
        expect(recordedEids(plugin, 3)).toEqual([a, b]);

        // Destroy b after the history window is built; its id stays on the free
        // list and is not reused in this test.
        world.despawn(b);
        expect(world.isAlive(b)).toBe(false);

        const px = world.fields(Position).x;
        const py = world.fields(Position).y;
        // Sentinel values in the dead entity's SoA slots detect any write-back.
        px[b] = -12345;
        py[b] = -67890;

        const inside = plugin.rewind(3, () => ({
            a: { ...world.get(a, Position) },
            bAlive: world.isAlive(b),
            bSlotX: px[b],
            bSlotY: py[b],
        }));

        expect(inside.bAlive).toBe(false);
        expect(inside.a.x).toBe(3);
        expect(inside.a.y).toBe(30);
        // The dead entity's fields are untouched by overlay and restore.
        expect(inside.bSlotX).toBe(-12345);
        expect(inside.bSlotY).toBe(-67890);
        expect(px[b]).toBe(-12345);
        expect(py[b]).toBe(-67890);

        // The surviving entity is restored to the latest live tick.
        const liveA = world.get(a, Position);
        expect(liveA.x).toBe(6);
        expect(liveA.y).toBe(60);

        // Subsequent rewinds keep skipping the dead slot.
        const latest = plugin.rewind(6, () => world.get(a, Position).x);
        expect(latest).toBe(6);
        expect(world.get(a, Position).x).toBe(6);
        expect(px[b]).toBe(-12345);
        expect(py[b]).toBe(-67890);
    });

    test('a record whose entities are all destroyed rewinds as a no-op overlay', () => {
        const world = makeWorld(64);
        const b = world.spawn();
        world.add(b, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        driveTicks(plugin, world, [b], 3, (t) => [t * 100, t]);
        expect(world.get(b, Position).x).toBe(300);

        world.despawn(b);
        const px = world.fields(Position).x;
        px[b] = 7; // sentinel in the dead slot

        let ran = false;
        const out = plugin.rewind(2, () => {
            ran = true;
            // No alive entity is overlaid; the callback simply observes the
            // current (empty of tracked entities) world.
            return 'hit-miss';
        });

        expect(ran).toBe(true);
        expect(out).toBe('hit-miss');
        // The dead slot is never written by overlay or restore.
        expect(px[b]).toBe(7);
        // A throwing callback on the all-dead record still propagates cleanly.
        expect(() =>
            plugin.rewind(2, () => {
                throw new Error('all-dead boom');
            }),
        ).toThrow('all-dead boom');
        expect(px[b]).toBe(7);
    });

    test('skips the destroyed historical entity even when the callback throws', () => {
        const world = makeWorld(64);
        const a = world.spawn();
        world.add(a, Position, { x: 0, y: 0 });
        const b = world.spawn();
        world.add(b, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        driveTicks(plugin, world, [a, b], 4, (t, _e, i) =>
            i === 0 ? [t, 0] : [t * 100, 0],
        );

        world.despawn(b);
        const px = world.fields(Position).x;
        px[b] = 31337;

        expect(() =>
            plugin.rewind(2, () => {
                expect(world.isAlive(b)).toBe(false);
                throw new Error('abort after hit');
            }),
        ).toThrow('abort after hit');

        expect(px[b]).toBe(31337);
        expect(world.get(a, Position).x).toBe(4);
    });

    test('recording excludes entities that were despawned while dirty bits linger', () => {
        const world = makeWorld(64);
        const a = world.spawn();
        world.add(a, Position, { x: 0, y: 0 });
        const b = world.spawn();
        world.add(b, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        // Both are dirty this tick...
        setPos(world, a, 11, 1);
        setPos(world, b, 22, 2);
        // ...then b is despawned. Despawn clears components but not the dirty
        // bitmap, so the dirty union still names b when onTick runs.
        world.despawn(b);
        expect(world.isAlive(b)).toBe(false);

        plugin.onTick(world, 1 / 20);

        // The tick record must only contain the living entity.
        expect(recordedEids(plugin, 1)).toEqual([a]);

        const px = world.fields(Position).x;
        px[b] = 4242;

        const seenA = plugin.rewind(1, () => world.get(a, Position).x);
        expect(seenA).toBe(11);
        expect(px[b]).toBe(4242);
        expect(world.get(a, Position).x).toBe(11);

        // Stale bits persist until clearAllDirty; the next tick must also filter.
        setPos(world, a, 33, 3);
        plugin.onTick(world, 1 / 20);
        expect(recordedEids(plugin, 2)).toEqual([a]);

        const seen2 = plugin.rewind(2, () => world.get(a, Position).x);
        expect(seen2).toBe(33);
        expect(px[b]).toBe(4242);
        expect(world.get(a, Position).x).toBe(33);
    });

    test('empty dirty set falls back to a full multi-entity record', () => {
        const world = makeWorld(64);
        const a = world.spawn();
        world.add(a, Position, { x: 0, y: 0 });
        const b = world.spawn();
        world.add(b, Position, { x: 0, y: 0 });
        world.clearAllDirty();

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 4; t++) {
            const p = world.fields(Position);
            // Direct writes with no markDirty: the dirty union is empty.
            p.x[a] = t * 7;
            p.x[b] = t * 13;
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        const inside = plugin.rewind(2, () => ({
            a: world.get(a, Position).x,
            b: world.get(b, Position).x,
        }));
        expect(inside.a).toBe(14);
        expect(inside.b).toBe(26);

        expect(world.get(a, Position).x).toBe(28);
        expect(world.get(b, Position).x).toBe(52);
    });

    test('ring wrap keeps recent exact rewind and nearest fallback working', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        // ringSize = ceil(0.1s * 10Hz) + 1 = 2: the ring wraps every two ticks.
        const plugin = new LagCompensation({ tickRate: 10, historyMs: 100, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 6; t++) {
            setPos(world, e, t * 100, 0);
            plugin.onTick(world, 0.1);
            world.clearAllDirty();
        }

        // The newest retained record is tick 6; exact rewind still hits it.
        expect(plugin.rewind(6, () => world.get(e, Position).x)).toBe(600);
        expect(world.get(e, Position).x).toBe(600);

        // Tick 1 was pruned by wrap: nearest retained tick is 5 (|5-1| < |6-1|).
        expect(plugin.rewind(1, () => world.get(e, Position).x)).toBe(500);
        expect(world.get(e, Position).x).toBe(600);

        // Far-future tick clamps to the newest record via nearest fallback.
        expect(plugin.rewind(999, () => world.get(e, Position).x)).toBe(600);
        expect(world.get(e, Position).x).toBe(600);
    });

    test('frequent spawn and despawn churn keeps records, rewind and restore consistent', () => {
        const world = makeWorld(8);
        const plugin = new LagCompensation({ tickRate: 20, historyMs: 1000, components: [Position] });
        plugin.onMount({ world } as any);

        // Rolling cohort of at most four entities: each tick spawns one, moves
        // the whole cohort to the tick value, then despawns the oldest after
        // warmup. Despawn leaves stale dirty bits and the small id pool forces
        // id reuse, exactly the unreliable path described in the task.
        const cohort: Entity[] = [];
        for (let t = 1; t <= 16; t++) {
            const e = world.spawn();
            world.add(e, Position, { x: t, y: t * 2 });
            cohort.push(e);

            for (const id of cohort) {
                const p = world.fields(Position);
                p.x[id] = t;
                p.y[id] = t * 2;
                world.markDirty(id, Position.__worldIndex!);
            }

            if (t > 4 && cohort.length > 4) {
                const old = cohort.shift()!;
                world.despawn(old);
            }

            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();

            // Every eid written into this tick's record was alive when recorded.
            for (const eid of recordedEids(plugin, t)) {
                expect(world.isAlive(eid)).toBe(true);
            }
        }

        const liveTick = 16;
        for (const id of world.getEntities()) {
            if (!world.has(id, Position)) continue;
            expect(world.get(id, Position).x).toBe(liveTick);
            expect(world.get(id, Position).y).toBe(liveTick * 2);
        }

        // Rewind to tick 10 after six more ticks of churn and id reuse. Every
        // visible value obeys y = 2x (all recorded ticks use that ratio), and
        // the call must not throw on destroyed/recycled ids.
        let seen = 0;
        expect(() =>
            plugin.rewind(10, () => {
                for (const id of world.getEntities()) {
                    if (!world.has(id, Position)) continue;
                    const p = world.get(id, Position);
                    expect(p.y).toBe(p.x * 2);
                    seen++;
                }
            }),
        ).not.toThrow();
        expect(seen).toBeGreaterThan(0);

        // Live state is fully restored after the churn-heavy rewind.
        for (const id of world.getEntities()) {
            if (!world.has(id, Position)) continue;
            expect(world.get(id, Position).x).toBe(liveTick);
            expect(world.get(id, Position).y).toBe(liveTick * 2);
        }

        // A second rewind with a throwing callback still restores everything.
        expect(() =>
            plugin.rewind(10, () => {
                throw new Error('churn callback failure');
            }),
        ).toThrow('churn callback failure');
        for (const id of world.getEntities()) {
            if (!world.has(id, Position)) continue;
            expect(world.get(id, Position).x).toBe(liveTick);
            expect(world.get(id, Position).y).toBe(liveTick * 2);
        }
    });
});
