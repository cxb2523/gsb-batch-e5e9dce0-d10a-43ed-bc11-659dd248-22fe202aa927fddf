/* =============================================================
   FORMICARIUM :: DEEP COLONY
   save.js - localStorage persistence
   ============================================================= */
(function (AF) {
  'use strict';

  var M = AF.M, v3 = M.v3, W = AF.W, A = AF.A, C = AF.C;
  var Save = {};
  var KEY = 'formicarium.deepcolony.v1';
  //  Bumped to 2: v1 saves predate the cross-module fields (creatures,
  //  corpses, sugar heap, wet soil). They still load - every added field is
  //  optional and its absence falls back to a clean, playable state.
  var SAVE_VERSION = 2;

  Save.save = function (game) {
    try {
      var d = {
        v: SAVE_VERSION, t: Date.now(), opts: game.opts, sim: game.sim,
        farms: [], cols: [], ants: [], items: [], links: [],
        creatures: [], corpses: [], heaps: [], wets: [],
        eventTimer: game.eventTimer, predTimer: game.predTimer
      };
      var fi, i;
      for (fi = 0; fi < game.world.farms.length; fi++) {
        var f = game.world.farms[fi];
        var fo = { owner: f.owner, hyg: f.hygiene, nodes: [], edges: [] };
        for (i = 0; i < f.nodes.length; i++) {
          var n = f.nodes[i];
          fo.nodes.push([n.pos[0], n.pos[1], n.pos[2], n.radius, n.type, n.build, n.isPort ? 1 : 0]);
        }
        for (i = 0; i < f.edges.length; i++) {
          var e = f.edges[i];
          fo.edges.push([f.nodes.indexOf(e.a), f.nodes.indexOf(e.b), e.radius, e.build]);
        }
        d.farms.push(fo);
        //  Wet soil is per-farm volumetric state.
        if (AF.Wet && f.wet) d.wets.push({ farm: fi, data: AF.Wet.serialize(f) });
      }
      for (i = 0; i < game.world.links.length; i++) {
        var L = game.world.links[i];
        d.links.push([
          game.world.farms.indexOf(L.a), game.world.farms.indexOf(L.b),
          L.a.nodes.indexOf(L.pa), L.b.nodes.indexOf(L.pb), L.edge.build
        ]);
      }
      for (i = 0; i < game.colonies.length; i++) {
        var c = game.colonies[i];
        var co = {
          name: c.name, sp: c.speciesKey, pl: c.isPlayer, def: c.defeated,
          r: [c.sugar, c.protein, c.water, c.biomass, c.minerals, c.research],
          hyg: c.hygiene, waste: c.waste, morale: c.morale,
          doc: Object.keys(c.doctrines), queue: c.queue.slice(),
          kills: c.kills, losses: c.losses,
          farms: c.farms.map(function (f) { return game.world.farms.indexOf(f); }),
          brood: c.brood.map(function (b) {
            return [b.caste, b.t, b.need, game.world.farms.indexOf(b.node.farm), b.node.farm.nodes.indexOf(b.node), b.off[0], b.off[1]];
          }),
          brain: c.brain ? c.brain.d.name : null
        };
        d.cols.push(co);
      }
      for (i = 0; i < game.ants.length; i++) {
        var a = game.ants[i];
        if (a.isDead()) continue;
        d.ants.push([
          game.colonies.indexOf(a.colony), a.caste,
          a.pos[0], a.pos[1], a.pos[2], a.yaw, a.hp, a.age, a.hunger, a.infected,
          game.world.farms.indexOf(a.farm),
          a.node ? a.farm.nodes.indexOf(a.node) : -1,
          a.mode === 'surface' ? 1 : 0
        ]);
      }
      for (i = 0; i < game.items.length; i++) {
        var it = game.items[i];
        if (it.dead) continue;
        //  The heap publishes temporary hidden entries so the foraging code
        //  can see the height field as food. They are derived every few
        //  frames from the heap itself, so persisting them would double the
        //  saved sugar; the heap field is the source of truth and is saved
        //  separately below.
        if (it.heap) continue;
        d.items.push([it.type, it.visual, it.pos[0], it.pos[1], it.pos[2], it.amount,
        game.world.farms.indexOf(it.farm), it.surface ? 1 : 0, it.rot, it.scale]);
      }
      //  Surface bestiary animals. Every field the update loop reads back,
      //  including the dead flag: a dead animal still in the list must come
      //  back dead so its carcass drops on the first post-load tick exactly
      //  as it would have in the original run.
      for (i = 0; i < game.predators.length; i++) {
        var p = game.predators[i];
        d.creatures.push([
          p.key, game.world.farms.indexOf(p.farm),
          p.pos[0], p.pos[1], p.pos[2], p.yaw, p.phase,
          p.hp, p.life, p.cd, p.wander, p.flee, p.feeding, p.curl,
          p.dead ? 1 : 0
        ]);
      }
      //  Ant corpses awaiting the undertakers.
      for (i = 0; i < game.corpses.length; i++) {
        var b = game.corpses[i];
        if (b.removed) continue;
        d.corpses.push([
          b.pos[0], b.pos[1], b.pos[2], b.yaw,
          game.colonies.indexOf(b.colony),
          game.world.farms.indexOf(b.farm),
          b.node ? b.farm.nodes.indexOf(b.node) : -1,
          b.caste, b.age, b.amount === undefined ? 1 : b.amount,
          b.surface ? 1 : 0, b.scale,
          b.taken ? 1 : 0, b.claimed || 0
        ]);
      }
      //  The sugar height field is one module-level singleton; it is saved
      //  once, tagged with the farm it is bound to.
      if (AF.Heap) {
        var heapFarm = (game.player && game.player.farms[0]) || game.activeFarm || game.world.farms[0];
        var heapData = AF.Heap.serialize();
        if (heapData) d.heaps.push({ farm: game.world.farms.indexOf(heapFarm), data: heapData });
      }
      localStorage.setItem(KEY, JSON.stringify(d));
      game.ui.notify('Colony saved (day ' + game.sim.day + ')');
      return true;
    } catch (err) {
      console.error(err);
      if (game.ui) game.ui.notify('Save failed: ' + err.message, true);
      return false;
    }
  };

  Save.has = function () { return !!localStorage.getItem(KEY); };

  //  Everything newGame leaves lying around that is not rebuilt from the
  //  save must be torn down here, so an object from the throwaway game can
  //  never reach the restored update loop. A plain field check is not
  //  enough: the particle solver and the heap are module singletons whose
  //  state survives both newGame and the replacement of every Game array.
  function clearTransientWorld(game) {
    if (AF.PS && AF.PS.reset) AF.PS.reset();      // old water drops / sugar grains
    if (AF.Heap && AF.Heap.reset) AF.Heap.reset();
    if (AF.FX && game.fx && game.fx.sys) game.fx.sys.n = 0;
  }

  Save.load = function (game) {
    var raw = localStorage.getItem(KEY);
    if (!raw) return false;
    var d;
    try { d = JSON.parse(raw); } catch (e) {
      Save.fallback(game, 'Save is unreadable - started a new colony instead');
      return false;
    }
    //  newGame gives us a fully playable world (farms, SDF volumes, wet
    //  volumes, props, a live colony). Every one of its generated objects is
    //  then either rebuilt from the save below or torn down explicitly, so
    //  none of them survive into the restored game.
    try {
      game.newGame(d.opts);
      clearTransientWorld(game);
      var world = game.world, i, k;

      // ---- 1. rebuild farms, nests and the tunnel graph ---------------
      if (!Array.isArray(d.farms) || d.farms.length !== world.farms.length) {
        throw new Error('farm list missing or mismatched');
      }
      for (i = 0; i < world.farms.length; i++) {
        var f = world.farms[i];
        var fo = d.farms[i];
        if (!fo || !Array.isArray(fo.nodes) || !Array.isArray(fo.edges)) {
          throw new Error('farm ' + i + ' is missing its nest data');
        }
        f.nodes.length = 0; f.edges.length = 0;
        f.owner = fo.owner;
        f.hygiene = fo.hyg;
        for (k = 0; k < fo.nodes.length; k++) {
          var nd = fo.nodes[k];
          var n = f.addNode(nd[0], nd[1], nd[2], nd[3], nd[4]);
          n.build = nd[5];
          if (nd[6]) n.isPort = true;
        }
        for (k = 0; k < fo.edges.length; k++) {
          var ed = fo.edges[k];
          f.addEdge(f.nodes[ed[0]], f.nodes[ed[1]], ed[2], ed[3]);
        }
        f.dirty = true;
      }
      // links
      world.links.length = 0;
      for (i = 0; i < (d.links || []).length; i++) {
        var Ld = d.links[i];
        var fa = world.farms[Ld[0]], fb = world.farms[Ld[1]];
        var pa = fa && fa.nodes[Ld[2]], pb = fb && fb.nodes[Ld[3]];
        if (!pa || !pb) continue;
        var link = { a: fa, b: fb, pa: pa, pb: pb, build: Ld[4], hp: 100, id: world.links.length };
        var e = {
          id: -1, farm: null, a: pa, b: pb, radius: 0.62, build: Ld[4],
          len: v3.dist(pa.pos, pb.pos), traffic: 0, link: link, pher: new Float32Array(5)
        };
        link.edge = e;
        pa.links.push({ node: pb, edge: e });
        pb.links.push({ node: pa, edge: e });
        world.links.push(link);
      }

      // ---- 2. colonies (the nests they reference now exist) ------------
      if (!Array.isArray(d.cols) || !d.cols.length) throw new Error('no colonies in save');
      game.colonies.length = 0;
      game.ants.length = 0;
      game.brains.length = 0;
      for (i = 0; i < d.cols.length; i++) {
        var co = d.cols[i];
        var col = new C.Colony({ name: co.name, species: co.sp, isPlayer: co.pl });
        col.sugar = co.r[0]; col.protein = co.r[1]; col.water = co.r[2];
        col.biomass = co.r[3]; col.minerals = co.r[4]; col.research = co.r[5];
        col.hygiene = co.hyg; col.waste = co.waste; col.morale = co.morale;
        col.kills = co.kills; col.losses = co.losses;
        col.defeated = co.def;
        col.queue = co.queue.slice();
        for (k = 0; k < co.doc.length; k++) col.doctrines[co.doc[k]] = true;
        for (k = 0; k < co.farms.length; k++) col.farms.push(world.farms[co.farms[k]]);
        col.recomputeMods();
        for (k = 0; k < co.brood.length; k++) {
          var b = co.brood[k];
          var bf = world.farms[b[3]];
          col.brood.push({ caste: b[0], t: b[1], need: b[2], stage: 0, node: bf.nodes[b[4]], off: [b[5], b[6]], rot: 0 });
        }
        game.colonies.push(col);
        if (co.pl) game.player = col;
      }
      // brains
      for (i = 0; i < game.colonies.length; i++) {
        var c2 = game.colonies[i];
        if (c2.isPlayer) continue;
        var brain = new AF.AI.Brain(c2, d.opts.difficulty || 'worker');
        c2.brain = brain;
        game.brains.push(brain);
      }
      // ants
      for (i = 0; i < (d.ants || []).length; i++) {
        var ad = d.ants[i];
        var owner = game.colonies[ad[0]];
        var farm = world.farms[ad[10]];
        if (!owner || !farm) continue;
        var ant = new A.Ant(owner, ad[1], farm, [ad[2], ad[3], ad[4]]);
        ant.yaw = ad[5]; ant.hp = ad[6]; ant.age = ad[7]; ant.hunger = ad[8]; ant.infected = ad[9];
        ant.node = ad[11] >= 0 ? farm.nodes[ad[11]] : null;
        ant.mode = ad[12] ? 'surface' : 'tunnel';
        owner.ants.push(ant);
        game.ants.push(ant);
        if (ant.caste === A.C.QUEEN) owner.queenAnt = ant;
      }
      // items
      game.items.length = 0;
      for (i = 0; i < (d.items || []).length; i++) {
        var id = d.items[i];
        game.items.push({
          type: id[0], visual: id[1], pos: v3.create(id[2], id[3], id[4]),
          amount: id[5], farm: world.farms[id[6]], surface: !!id[7],
          dead: false, claimed: 0, rot: id[8], scale: id[9], bob: 0
        });
      }

      // ---- 3. corpses: rebuilt only now, so farm/node/colony refs are
      //         all the reconstructed objects, never new-game leftovers --
      game.corpses.length = 0;
      for (i = 0; i < (d.corpses || []).length; i++) {
        var bd = d.corpses[i];
        var bFarm = world.farms[bd[5]];
        var bCol = game.colonies[bd[4]];
        if (!bFarm || !bCol) continue;
        game.corpses.push({
          pos: v3.create(bd[0], bd[1], bd[2]), yaw: bd[3],
          colony: bCol, farm: bFarm,
          node: bd[6] >= 0 ? bFarm.nodes[bd[6]] : null,
          caste: bd[7], age: bd[8], amount: bd[9] === undefined ? 1 : bd[9],
          surface: !!bd[10], scale: bd[11],
          taken: !!bd[12], claimed: bd[13] || 0, removed: false
        });
      }

      // ---- 4. creatures: same construction path as a live spawn --------
      game.predators.length = 0;
      for (i = 0; i < (d.creatures || []).length; i++) {
        var pd = d.creatures[i];
        var pFarm = world.farms[pd[1]];
        if (!pFarm || !AF.Game.BESTIARY[pd[0]]) continue;
        var restored = game.restoreCreature({
          key: pd[0],
          pos: [pd[2], pd[3], pd[4]], yaw: pd[5], phase: pd[6],
          hp: pd[7], life: pd[8], cd: pd[9], wander: pd[10],
          flee: pd[11], feeding: pd[12], curl: pd[13], dead: !!pd[14]
        }, pFarm);
        if (!restored) continue;
        //  A dead creature must not linger in the predator list past the
        //  first update tick - that tick drops its carcass and removes it.
        //  Its hp is clamped to the species ceiling on restore.
        if (restored.hp > restored.def.hp) restored.hp = restored.def.hp;
        if (restored.hp <= 0) restored.dead = true;
      }

      // ---- 5. rebake the soil fields against the reconstructed nests ----
      //  The heap ground is sampled from these SDFs, so the bake has to
      //  happen before the heap is restored.
      game.sim = d.sim;
      if (typeof d.eventTimer === 'number') game.eventTimer = d.eventTimer;
      if (typeof d.predTimer === 'number') game.predTimer = d.predTimer;
      game.rebakeAll();

      // ---- 6. wet soil volumes, then the sugar heap ---------------------
      var wetPartial = false;
      for (i = 0; i < (d.wets || []).length; i++) {
        var wd = d.wets[i];
        var wFarm = world.farms[wd.farm];
        if (!wFarm || !AF.Wet || !AF.Wet.restore(wFarm, wd.data)) wetPartial = true;
      }
      if (AF.Heap) {
        var heapFarm = world.farms[0];
        var heapRec = null;
        for (i = 0; i < (d.heaps || []).length; i++) {
          if (world.farms[d.heaps[i].farm]) { heapRec = d.heaps[i]; heapFarm = world.farms[d.heaps[i].farm]; break; }
        }
        if (heapRec) {
          if (!AF.Heap.restore(heapFarm, heapRec.data)) wetPartial = true;
        } else {
          //  No saved heap (v1 save, or a completely dry run): bind a clean
          //  field to the right farm so the first pour lands correctly.
          AF.Heap.init(heapFarm);
          AF.Heap.ready = true;
        }
      }

      game.selection = [];
      game.state = 'play';
      AF.UI.hideMenu();
      AF.UI.hideBoot();
      if (wetPartial) {
        game.ui.notify('Colony restored - some terrain fields were reset', true);
      } else {
        game.ui.notify('Colony restored - day ' + game.sim.day);
      }
      return true;
    } catch (err) {
      console.error('load failed', err);
      //  Half-restored worlds are worse than none: discard whatever the
      //  attempt built and hand back a complete, playable new game.
      Save.fallback(game, 'Save is corrupt or from an older build');
      return false;
    }
  };

  //  A failed load must never strand the player in a half-rebuilt world.
  //  Start a fresh game with the saved options when they are usable, else
  //  with the default setup, and say so.
  var DEFAULT_OPTS = { species: 'rufa', difficulty: 'scout', quality: 'high' };
  Save.fallback = function (game, msg) {
    var opts = null;
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.opts && typeof parsed.opts === 'object') opts = parsed.opts;
      }
    } catch (e) { opts = null; }
    //  Two attempts: the saved options first, then a known-good default if
    //  those are themselves what broke the load.
    var started = false;
    try {
      game.newGame(opts || DEFAULT_OPTS);
      started = true;
    } catch (e1) {
      console.error('fallback with saved options failed', e1);
      try {
        game.newGame(DEFAULT_OPTS);
        started = true;
      } catch (e2) {
        console.error('fallback new game failed', e2);
      }
    }
    if (!started) return;
    try {
      clearTransientWorld(game);
      if (AF.Heap) {
        var hf = (game.player && game.player.farms[0]) || game.world.farms[0];
        if (hf) { AF.Heap.init(hf); AF.Heap.ready = true; }
      }
      game.rebakeAll();
      game.state = 'play';
      if (AF.UI) { AF.UI.hideMenu(); AF.UI.hideBoot(); }
      if (game.ui) game.ui.notify(msg, true);
    } catch (e3) {
      console.error('fallback cleanup failed', e3);
    }
  };

  AF.Save = Save;
})(window.AF = window.AF || {});
