import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { radiusForMass } from "../src/physics/body.js";
import { directAccelerations } from "../src/physics/gravity.js";
import { INTEGRATORS, Workspace } from "../src/physics/integrators.js";
import { ADAPTIVE_ETA, DEFAULT_CONFIG, Simulation } from "../src/physics/simulation.js";
import { createRng } from "../src/physics/rng.js";
import { loadState, storeState } from "../src/physics/state.js";
import { assertClose } from "./helpers.js";

/**
 * @param {Simulation} sim
 * @param {number} n
 * @param {number} seed
 */
function scatter(sim, n, seed) {
	const rng = createRng(seed);
	for (let i = 0; i < n; i++) {
		sim.addBody({
			m: 1000 + rng() * 9000,
			x: (rng() - 0.5) * 2000,
			y: (rng() - 0.5) * 2000,
			vx: (rng() - 0.5) * 20,
			vy: (rng() - 0.5) * 20,
		});
	}
}

describe("Simulation", () => {
	it("validates bodies and config", () => {
		const sim = new Simulation();
		assert.throws(() => sim.addBody({ m: 0, x: 0, y: 0 }), RangeError);
		assert.throws(() => sim.addBody({ m: 1, x: Number.NaN, y: 0 }), RangeError);
		assert.throws(() => sim.addBody({ m: 1, x: 0, y: 0, vx: Infinity }), RangeError);
		assert.throws(() => sim.configure({ integrator: "magic" }), RangeError);
		assert.throws(() => sim.configure({ restitution: 2 }), RangeError);
		assert.throws(() => sim.step(0), RangeError);
		assert.throws(() => new Simulation({ solver: /** @type {any} */ ("fmm") }), RangeError);
	});

	it("assigns ids, radius, default color and tracks revisions", () => {
		const sim = new Simulation();
		const a = sim.addBody({ m: 5000, x: 1, y: 2 });
		const b = sim.addBody({ m: 1000, x: 100, y: 2, color: "#123456" });
		assert.notEqual(a.id, b.id);
		assertClose(a.r, radiusForMass(5000), 1e-12);
		assert.equal(a.color, "#bbbb99");
		assert.equal(sim.revision, 2);
		assert.equal(
			sim.removeWhere((x) => x === b),
			1,
		);
		assert.equal(sim.revision, 3);
		assert.equal(
			sim.removeWhere(() => false),
			0,
		);
		assert.equal(sim.revision, 3);
	});

	it("advances time even when empty and clear() resets it", () => {
		const sim = new Simulation();
		sim.step(0.5);
		sim.step(0.5);
		assert.equal(sim.time, 1);
		assert.equal(sim.steps, 2);
		sim.addBody({ m: 1000, x: 0, y: 0 });
		sim.clear();
		assert.equal(sim.bodies.length, 0);
		assert.equal(sim.time, 0);
	});

	it("moves a lone body in a straight line", () => {
		const sim = new Simulation();
		const b = sim.addBody({ m: 1000, x: 0, y: 0, vx: 3, vy: -4 });
		for (let k = 0; k < 10; k++) sim.step(0.1);
		assertClose(b.x, 3, 1e-12);
		assertClose(b.y, -4, 1e-12);
	});

	it("applies drag as exact exponential decay", () => {
		const sim = new Simulation({ drag: 0.5 });
		const b = sim.addBody({ m: 1000, x: 0, y: 0, vx: 10 });
		for (let k = 0; k < 100; k++) sim.step(0.01);
		assertClose(b.vx, 10 * Math.exp(-0.5), 1e-9);
	});

	it("conserves momentum and energy without collisions", () => {
		const sim = new Simulation({ mergeChance: 0, bounceChance: 0 });
		scatter(sim, 40, 1);
		const before = sim.diagnostics();
		for (let k = 0; k < 200; k++) sim.step(1 / 75);
		const after = sim.diagnostics();
		assertClose(after.momentum.x, before.momentum.x, 1e-6 * before.mass);
		assertClose(after.momentum.y, before.momentum.y, 1e-6 * before.mass);
		assertClose(after.total, before.total, 1e-3 * Math.abs(before.total));
	});

	it("leapfrog conserves angular momentum to round-off", () => {
		const sim = new Simulation({ mergeChance: 0, bounceChance: 0, integrator: "leapfrog" });
		scatter(sim, 40, 1);
		const before = sim.diagnostics().angularMomentum;
		for (let k = 0; k < 200; k++) sim.step(1 / 75);
		assertClose(sim.diagnostics().angularMomentum, before, 1e-9 * Math.abs(before));
	});

	it("Barnes–Hut tracks the direct solver closely", () => {
		const direct = new Simulation({ mergeChance: 0, bounceChance: 0 });
		const tree = new Simulation({
			mergeChance: 0,
			bounceChance: 0,
			solver: "barnes-hut",
			theta: 0.3,
		});
		scatter(direct, 150, 5);
		scatter(tree, 150, 5);
		for (let k = 0; k < 50; k++) {
			direct.step(1 / 75);
			tree.step(1 / 75);
		}
		let maxDiff = 0;
		for (let i = 0; i < direct.bodies.length; i++) {
			const a = direct.bodies[i];
			const b = tree.bodies[i];
			maxDiff = Math.max(maxDiff, Math.hypot(a.x - b.x, a.y - b.y));
		}
		assert.ok(maxDiff < 0.5, `max position difference ${maxDiff}`);
	});

	it("merges colliding bodies, conserving mass and momentum", () => {
		const sim = new Simulation({ mergeChance: 1, bounceChance: 0 });
		sim.addBody({ m: 1000, x: -1, y: 0, vx: 50 });
		sim.addBody({ m: 3000, x: 1, y: 0, vx: -10 });
		const rev = sim.revision;
		sim.step(0.01);
		assert.equal(sim.bodies.length, 1);
		assert.equal(sim.mergeCount, 1);
		assert.ok(sim.revision > rev);
		const [merged] = sim.bodies;
		assert.equal(merged.m, 4000);
		const { momentum } = sim.diagnostics();
		assertClose(momentum.x, 1000 * 50 - 3000 * 10, 1e-6);
	});

	it("bounces colliding bodies apart", () => {
		const sim = new Simulation({ mergeChance: 0, bounceChance: 1, restitution: 1 });
		const a = sim.addBody({ m: 1000, x: -1, y: 0, vx: 20 });
		const b = sim.addBody({ m: 1000, x: 1, y: 0, vx: -20 });
		sim.step(0.001);
		assert.equal(sim.bodies.length, 2);
		assert.ok(a.vx < 0 && b.vx > 0, `${a.vx}, ${b.vx}`);
	});

	it("lets bodies pass through each other when collisions are off", () => {
		const sim = new Simulation({ mergeChance: 0, bounceChance: 0 });
		sim.addBody({ m: 1000, x: -1, y: 0 });
		sim.addBody({ m: 1000, x: 1, y: 0 });
		sim.step(0.01);
		assert.equal(sim.bodies.length, 2);
	});

	it("drops bodies whose state became non-finite", () => {
		const sim = new Simulation();
		sim.addBody({ m: 1000, x: 0, y: 0 });
		sim.addBody({ m: 1000, x: 100, y: 0 }).vx = Number.NaN;
		sim.step(0.01);
		assert.equal(sim.bodies.length, 1);
		assert.ok(Number.isFinite(sim.bodies[0].x));
	});

	it("reports diagnostics and the heaviest body", () => {
		const sim = new Simulation();
		assert.equal(sim.heaviestBody(), undefined);
		assert.deepEqual(sim.diagnostics().centerOfMass, { x: 0, y: 0 });
		sim.addBody({ m: 1000, x: 0, y: 0, vx: 2 });
		const heavy = sim.addBody({ m: 3000, x: 100, y: 0 });
		const d = sim.diagnostics();
		assert.equal(sim.heaviestBody(), heavy);
		assert.equal(d.mass, 4000);
		assertClose(d.centerOfMass.x, 75, 1e-12);
		assertClose(d.kinetic, 2000, 1e-12);
		assert.ok(d.potential < 0);
		assert.ok(Number.isNaN(sim.diagnostics({ potential: false }).total));
	});

	it("can switch integrators and solvers mid-run", () => {
		const sim = new Simulation();
		scatter(sim, 30, 2);
		for (const integrator of ["euler", "leapfrog", "yoshida4", "rk4"]) {
			for (const solver of /** @type {const} */ (["direct", "barnes-hut"])) {
				sim.configure({ integrator, solver });
				sim.step(1 / 75);
			}
		}
		assert.ok(sim.bodies.every((b) => Number.isFinite(b.x) && Number.isFinite(b.vy)));
	});
});

/**
 * A light body on a highly eccentric orbit (apoapsis 300, periapsis 15) around a
 * heavy one, starting at apoapsis. At dt = 1/75 the periapsis pass takes only a few
 * steps, which RK4 handles badly.
 *
 * @param {Simulation} sim
 */
function eccentricOrbit(sim) {
	const M = 1e7;
	const m = 1000;
	const ra = 300;
	const rp = 15;
	const v = Math.sqrt((M * 2 * rp) / (ra * (ra + rp)));
	sim.addBody({ m: M, x: 0, y: 0, vy: (-m * v) / M });
	sim.addBody({ m, x: ra, y: 0, vy: v });
	const a = (ra + rp) / 2;
	return { period: 2 * Math.PI * Math.sqrt(a ** 3 / (M + m)) };
}

describe("Simulation adaptive substepping", () => {
	it("is off by default and validates its settings", () => {
		assert.equal(DEFAULT_CONFIG.adaptive, false);
		assert.equal(DEFAULT_CONFIG.maxSubsteps, 32);
		assert.ok(ADAPTIVE_ETA > 0 && ADAPTIVE_ETA < 1);
		const sim = new Simulation({ adaptive: true, maxSubsteps: 1 });
		assert.equal(sim.config.maxSubsteps, 1);
		for (const bad of [0, -3, 1.5, Number.NaN, Infinity, /** @type {any} */ ("8")]) {
			assert.throws(() => sim.configure({ maxSubsteps: bad }), RangeError, String(bad));
		}
		assert.throws(() => sim.configure({ adaptive: /** @type {any} */ ("yes") }), RangeError);
		assert.throws(() => new Simulation({ adaptive: /** @type {any} */ (1) }), RangeError);
	});

	it("leaves the fixed-step path bit-identical when off", () => {
		const gamma = 0.3;
		const dt = 1 / 75;
		const sim = new Simulation({
			mergeChance: 0,
			bounceChance: 0,
			drag: gamma,
			adaptive: false,
		});
		scatter(sim, 25, 7);
		// Reference: the plain drag-kick-drag Strang splitting with RK4 and direct gravity.
		const bodies = sim.bodies.map((b) => ({ ...b }));
		const workspace = new Workspace();
		let state = loadState(bodies);
		const decay = Math.exp((-gamma * dt) / 2);
		for (let k = 0; k < 40; k++) {
			sim.step(dt);
			assert.equal(sim.lastSubsteps, 1);
			state = loadState(bodies, state);
			for (let i = 0; i < state.n; i++) {
				state.vx[i] *= decay;
				state.vy[i] *= decay;
			}
			const s = state;
			INTEGRATORS.rk4.step(
				s,
				dt,
				(x, y, ax, ay) => directAccelerations(s, x, y, ax, ay, 1),
				workspace,
			);
			for (let i = 0; i < state.n; i++) {
				state.vx[i] *= decay;
				state.vy[i] *= decay;
			}
			storeState(state, bodies);
		}
		sim.bodies.forEach((b, i) => {
			assert.equal(b.x, bodies[i].x);
			assert.equal(b.y, bodies[i].y);
			assert.equal(b.vx, bodies[i].vx);
			assert.equal(b.vy, bodies[i].vy);
		});
	});

	it("splits each step into equal substeps and keeps time exact", () => {
		const adaptive = new Simulation({ mergeChance: 0, bounceChance: 0, adaptive: true });
		const fixed = new Simulation({ mergeChance: 0, bounceChance: 0 });
		eccentricOrbit(adaptive);
		eccentricOrbit(fixed);
		const dt = 1 / 75;
		let substepped = false;
		for (let k = 0; k < 150; k++) {
			adaptive.step(dt);
			const n = adaptive.lastSubsteps;
			assert.ok(Number.isInteger(n) && n >= 1 && n <= 32);
			substepped ||= n > 1;
			// The same as n plain steps of dt / n, bit for bit.
			for (let j = 0; j < n; j++) fixed.step(dt / n);
			adaptive.bodies.forEach((b, i) => {
				assert.equal(b.x, fixed.bodies[i].x);
				assert.equal(b.vy, fixed.bodies[i].vy);
			});
		}
		assert.ok(substepped, "the periapsis pass should need substeps");
		assert.equal(adaptive.steps, 150);
		let expected = 0;
		for (let k = 0; k < 150; k++) expected += dt;
		assert.equal(adaptive.time, expected);
	});

	it("uses one substep when nothing accelerates and respects maxSubsteps", () => {
		const empty = new Simulation({ adaptive: true });
		empty.step(0.1);
		assert.equal(empty.lastSubsteps, 1);
		const lone = new Simulation({ adaptive: true });
		lone.addBody({ m: 1000, x: 0, y: 0, vx: 3 });
		lone.step(0.1);
		assert.equal(lone.lastSubsteps, 1);
		assertClose(lone.bodies[0].x, 0.3, 1e-12);

		// A body grazing a heavy star needs many substeps at a coarse step.
		/** @param {number} maxSubsteps */
		const graze = (maxSubsteps) => {
			const sim = new Simulation({
				mergeChance: 0,
				bounceChance: 0,
				adaptive: true,
				maxSubsteps,
			});
			sim.addBody({ m: 1e7, x: 0, y: 0 });
			sim.addBody({ m: 1000, x: 12, y: 0, vy: 900 });
			sim.step(1 / 20);
			return sim.lastSubsteps;
		};
		assert.ok(graze(1000) > 4, `unclamped ${graze(1000)}`);
		assert.equal(graze(4), 4);
		assert.equal(graze(1), 1);
	});

	it("re-estimates as soon as bodies are added", () => {
		const sim = new Simulation({ mergeChance: 0, bounceChance: 0, adaptive: true });
		const star = sim.addBody({ m: 1e7, x: 0, y: 0 });
		sim.addBody({ m: 1000, x: 400, y: 0, vy: Math.sqrt(1e7 / 400) });
		sim.step(1 / 75);
		assert.equal(sim.lastSubsteps, 1);
		sim.addBody({ m: 1000, x: star.x + 14, y: star.y, vy: 800 });
		sim.step(1 / 75);
		assert.ok(sim.lastSubsteps > 1, `got ${sim.lastSubsteps}`);
	});

	it("conserves energy far better on an eccentric orbit at the same dt", () => {
		/**
		 * @param {string} integrator
		 * @param {boolean} adaptive
		 */
		const drift = (integrator, adaptive) => {
			const sim = new Simulation({ mergeChance: 0, bounceChance: 0, integrator, adaptive });
			const { period } = eccentricOrbit(sim);
			const e0 = sim.diagnostics().total;
			const steps = Math.round(2 * period * 75);
			for (let k = 0; k < steps; k++) sim.step(1 / 75);
			return Math.abs((sim.diagnostics().total - e0) / e0);
		};
		const rk4Off = drift("rk4", false);
		const rk4On = drift("rk4", true);
		assert.ok(rk4Off > 0.1, `fixed-step RK4 drift ${rk4Off}`);
		assert.ok(rk4On < 1e-3, `adaptive RK4 drift ${rk4On}`);
		const yoshidaOn = drift("yoshida4", true);
		assert.ok(yoshidaOn < drift("yoshida4", false) / 5, `adaptive Yoshida drift ${yoshidaOn}`);
	});

	it("catches collisions that a single coarse step would tunnel through", () => {
		/** @param {boolean} adaptive */
		const run = (adaptive) => {
			const sim = new Simulation({ mergeChance: 1, bounceChance: 0, adaptive });
			sim.addBody({ m: 1e7, x: 0, y: 0 });
			sim.addBody({ m: 1000, x: -14, y: 0, vx: 3000 });
			sim.step(1 / 75);
			return sim;
		};
		assert.equal(run(false).bodies.length, 2);
		const adaptive = run(true);
		assert.equal(adaptive.bodies.length, 1);
		assert.equal(adaptive.mergeCount, 1);
	});

	it("keeps one contact's outcome across every substep of a contact, reusing the record", () => {
		// A light body dives through a heavy, stiff core: the dive overlaps for many
		// substeps per step. mergeChance 0 means the pair can never merge, so the two
		// bodies survive the whole encounter and the single record stays observable.
		const make = () =>
			new Simulation({
				mergeChance: 0,
				bounceChance: 0.5,
				adaptive: true,
				maxSubsteps: 64,
			});
		const adaptive = make();
		const fixed = make();
		fixed.configure({ adaptive: false });
		const star = adaptive.addBody({ m: 1e7, x: 0, y: 0 });
		const flyer = adaptive.addBody({ m: 1000, x: 2.5, y: 0, vx: -200, vy: 600 });
		// Identical system in the fixed-step mirror.
		fixed.addBody({ m: 1e7, x: 0, y: 0 });
		fixed.addBody({ m: 1000, x: 2.5, y: 0, vx: -200, vy: 600 });
		const key = `${star.id},${flyer.id}`;
		const dt = 1 / 20;
		let contactSteps = 0;
		let multiSubstepContacts = 0;
		/** @type {number | undefined} */
		let heldOutcome;
		for (let k = 0; k < 120 && adaptive.bodies.length === 2; k++) {
			adaptive.step(dt);
			assert.ok(adaptive.lastSubsteps > 1, "the stiff core dive must use substeps");
			const n = adaptive.lastSubsteps;
			for (let j = 0; j < n; j++) fixed.step(dt / n);
			const record = adaptive.activeContacts.find(([pair]) => pair === key);
			if (record) {
				contactSteps++;
				multiSubstepContacts += n > 1 ? 1 : 0;
				// The same record is reused by every substep: one outcome for the whole
				// encounter, never re-rolled (which would flip bounce <-> pass midway).
				if (heldOutcome === undefined) heldOutcome = record[1];
				else
					assert.equal(
						record[1],
						heldOutcome,
						"an encounter must not change its outcome midway",
					);
			}
			// Reusing the same record also means the seeded roll sequence is untouched:
			// the adaptive run stays bit-identical to the equivalent fixed substeps.
			assert.equal(adaptive.bodies.length, fixed.bodies.length);
			adaptive.bodies.forEach((b, i) => {
				const g = fixed.bodies[i];
				assert.equal(b.id, g.id);
				assert.equal(b.x, g.x);
				assert.equal(b.y, g.y);
				assert.equal(b.vx, g.vx);
				assert.equal(b.vy, g.vy);
			});
			assert.deepEqual(adaptive.activeContacts, fixed.activeContacts);
		}
		assert.ok(contactSteps > 50, "the pair must stay in contact for many steps");
		assert.ok(multiSubstepContacts > 50, "the contact must span many multi-substep steps");
		assert.equal(contactSteps, multiSubstepContacts);
	});

	it("forgets a contact only once the bodies really separate", () => {
		// Many slow pairs (the grid needs several bodies) pass through each other, then
		// keep drifting apart. Every record must be dropped when its pair separates and
		// never come back while the bodies move further away.
		const sim = new Simulation({ mergeChance: 0.3, bounceChance: 0, G: 1e-12, adaptive: true });
		const pairKeys = [];
		for (let k = 0; k < 80; k++) {
			const y = k * 60;
			const a = sim.addBody({ m: 5000, x: -4, y, vx: 8 });
			const b = sim.addBody({ m: 5000, x: 4, y, vx: -8 });
			pairKeys.push(`${a.id},${b.id}`);
		}
		let sawContact = false;
		let emptiedAt = -1;
		for (let k = 0; k < 400; k++) {
			sim.step(1 / 200);
			const keys = new Set(sim.activeContacts.map(([pair]) => pair));
			if (keys.size > 0) {
				sawContact = true;
				// Every held record belongs to a real pair that still exists.
				for (const pair of keys) assert.ok(pairKeys.includes(pair));
				assert.equal(emptiedAt, -1, "a contact must not reappear after it ended");
			} else if (sawContact && emptiedAt < 0) {
				emptiedAt = k;
			}
		}
		assert.ok(sawContact, "the pairs must have touched at some point");
		assert.ok(emptiedAt >= 0, "every contact must eventually end");
		assert.equal(sim.activeContacts.length, 0, "records are dropped once the bodies separate");
	});

	it("invalidates contact records of merged bodies immediately, keeping unrelated ones", () => {
		// mergeChance 0 + bounceChance 0.5 rolls only BOUNCE/PASS, so no pair merges out
		// from under the setup until we raise the merge chance.
		const sim = new Simulation({ mergeChance: 0, bounceChance: 0.5, G: 1e-12 });
		const a = sim.addBody({ m: 5000, x: -3, y: 0 });
		const b = sim.addBody({ m: 5000, x: 0, y: 0 });
		const c = sim.addBody({ m: 5000, x: 100, y: 0 });
		const d = sim.addBody({ m: 5000, x: 102.5, y: 0 });
		const deadKey = `${a.id},${b.id}`;
		const liveKey = `${c.id},${d.id}`;
		sim.step(1 / 300);
		assert.deepEqual(sim.activeContacts.map(([pair]) => pair).sort(), [deadKey, liveKey]);
		// Deleting one body drops only records that mention it; the other pair survives.
		sim.removeWhere((body) => body.id === a.id);
		assert.deepEqual(
			sim.activeContacts.map(([pair]) => pair),
			[liveKey],
		);
		assert.ok(
			sim.activeContacts.every(([pair]) => !pair.split(",").map(Number).includes(a.id)),
		);

		// A probabilistic merge under adaptive substepping: every record keyed to an
		// absorbed id is invalidated the moment the merge happens.
		const mergeSim = new Simulation({
			mergeChance: 0.6,
			bounceChance: 0.2,
			adaptive: true,
			maxSubsteps: 64,
		});
		const pairIds = [];
		for (let k = 0; k < 12; k++) {
			const p = mergeSim.addBody({ m: 5000, x: k * 60, y: 0 });
			const q = mergeSim.addBody({ m: 5000, x: k * 60 + 3, y: 0 });
			pairIds.push([p.id, q.id]);
		}
		let merges = 0;
		for (let k = 0; k < 200; k++) {
			const before = mergeSim.bodies.length;
			mergeSim.step(1 / 100);
			if (mergeSim.bodies.length < before) merges++;
			const live = new Set(mergeSim.bodies.map((body) => body.id));
			for (const [pair] of mergeSim.activeContacts) {
				const [lo, hi] = pair.split(",").map(Number);
				assert.ok(live.has(lo) && live.has(hi), "no record may name a merged-away body");
			}
		}
		assert.ok(merges > 0, "at least one pair should have merged");
		assert.ok(pairIds.some(([lo]) => !mergeSim.bodies.some((body) => body.id === lo)));
	});

	it("never lets a newly added body inherit a previous body's contact result", () => {
		const sim = new Simulation({
			mergeChance: 0.5,
			bounceChance: 0.3,
			adaptive: true,
			maxSubsteps: 64,
		});
		const a = sim.addBody({ m: 5000, x: -2, y: 0, vx: 30 });
		const b = sim.addBody({ m: 5000, x: 2, y: 0, vx: -30 });
		const oldKey = `${a.id},${b.id}`;
		// Run until the pair merges (its record must have been invalidated).
		let guard = 0;
		while (sim.bodies.length === 2 && guard++ < 400) sim.step(1 / 100);
		assert.equal(sim.bodies.length, 1);
		assert.equal(sim.activeContacts.length, 0);
		const survivorId = sim.bodies[0].id;
		const maxOldId = survivorId;
		// A brand new body always gets a fresh id, so it cannot match an old record key.
		const fresh = sim.addBody({ m: 5000, x: sim.bodies[0].x + 2, y: 0 });
		assert.ok(fresh.id > maxOldId, "new bodies take ids that never belonged to a dead body");
		sim.step(1 / 100);
		for (const [pair, outcome] of sim.activeContacts) {
			const [lo, hi] = pair.split(",").map(Number);
			assert.ok([survivorId, fresh.id].includes(lo) && [survivorId, fresh.id].includes(hi));
			assert.ok([0, 1, 2].includes(outcome));
		}
		assert.ok(
			sim.activeContacts.every(([pair]) => pair !== oldKey),
			"the old pair's key must never come back",
		);
	});

	it("keeps no contact records when collisions are disabled", () => {
		// Constructed with collisions off, even while bodies deeply overlap.
		const off = new Simulation({ mergeChance: 0, bounceChance: 0, adaptive: true });
		off.addBody({ m: 5000, x: -1, y: 0 });
		off.addBody({ m: 5000, x: 1, y: 0 });
		for (let k = 0; k < 10; k++) {
			off.step(1 / 100);
			assert.equal(off.activeContacts.length, 0);
		}

		// And switching collisions off at runtime clears records immediately.
		const sim = new Simulation({ mergeChance: 0.3, bounceChance: 0.3, adaptive: true });
		const a = sim.addBody({ m: 5000, x: -3, y: 0 });
		const b = sim.addBody({ m: 5000, x: 0, y: 0 });
		sim.step(1 / 300);
		assert.ok(sim.activeContacts.some(([pair]) => pair === `${a.id},${b.id}`));
		sim.configure({ mergeChance: 0, bounceChance: 0 });
		assert.equal(sim.activeContacts.length, 0, "configure() must drop existing records");
		// They stay empty on subsequent steps even though the bodies still overlap.
		sim.step(1 / 300);
		assert.equal(sim.activeContacts.length, 0);
	});
});
