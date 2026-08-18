/* PS2 CALC: survival stats, skill tree with the game's real costs, and the exact skill-tree optimizer.
   Game data: data/skillnodes.json (SkillTreeConfig, SkillService/Stats, ClanSkills, Powers, Items), rules.survivalModel.
   Stat totals follow PlayerStatResolver: every source adds to one pool; factors are stored as 1 + bonus. No DOM here. */
(function initSurvival() {
  'use strict';
  const E = window.PS2Engine, D = E.D, C = E.C;
  const SN = D.skillnodes, SM = D.rules.survivalModel;
  const BR = SN.statBranches, BRK = BR.map((b) => b.key), BY = Object.fromEntries(BR.map((b) => [b.key, b]));
  const TREE_LABEL = { maxHealth: 'Max Health', healthRegen: 'Health Regen Speed', maxStamina: 'Max Stamina', staminaRegen: 'Stamina Regen Speed', blockPoints: 'Block Points', blockRegen: 'Block Regen', additionalDamage: 'Additional Damage' };

  /* ---------------- skill tree (SkillTreeholder + SkillService/Stats) ---------------- */
  const nodesOf = (key) => E.treeNodes(key);
  /* SkillService.Stats.GetStatValue: v1 = n for ratio stats, n - 1 otherwise; ratio stats add (value - 1) to the pool */
  function branchValue(key, n) {
    const br = BY[key]; n = Math.max(0, Math.min(nodesOf(key), Math.round(+n || 0))); if (!br || !n) return 0;
    const v = br.value; if (v.custom && v.custom[n - 1] !== undefined) return br.isRatio ? v.custom[n - 1] - 1 : v.custom[n - 1];
    const v1 = br.isRatio ? n : n - 1;
    const val = (v.start ?? 1) + (v.stepFactor || 0) * v1 + (v.stepAccel || 0) * v1 * (v1 - 1) / 2;
    return br.isRatio ? val - 1 : val;
  }
  /* node n costs round(Start + Increment × (n − 1)) (Stats.buildRequirements); no Rule = the default SkillPoints rule (3n) */
  const ruleOf = (key) => (BY[key] && BY[key].rule) || SN.defaultNodeRule;
  const nodeCost = (rule, n) => Math.round(rule.start + rule.increment * (n - 1));
  function branchCost(key, n) { const r = ruleOf(key); let s = 0; for (let i = 1; i <= n; i++) s += nodeCost(r, i); return s; }
  const movesCostN = (n) => { let s = 0; for (let i = 1; i <= n; i++) s += nodeCost(SN.defaultNodeRule, i); return s; };
  const budget = (level) => (SN.startingSkillPoints || 0) + SN.skillPointsPerLevel * (Math.max(1, Math.min(C.maxLevel, Math.round(+level || 1))) - 1);
  /* move groups of a build: art, clan (race-filtered like ClanSkills.SkillsFor), weapon, fighting style, innate */
  function moveGroups(b) {
    const raceOk = (x) => !x.race || x.race.map((r) => r.toLowerCase()).includes(b.faction);
    const w = b.weapon && SN.weapons[b.weapon];
    return [
      { id: 'art', label: b.art || (b.faction === 'slayer' ? 'Breathing' : 'Blood Demon Art'), nodes: (b.art && SN.arts[b.art]) || [] },
      { id: 'clan', label: b.clan ? b.clan + ' (clan skills)' : 'Clan skills', nodes: ((b.clan && SN.clans[b.clan]) || []).filter(raceOk).map((x) => x.name) },
      { id: 'weapon', label: b.weapon ? b.weapon + ' (weapon moves)' : 'Weapon moves', nodes: w || [] },
      { id: 'style', label: b.style ? b.style + ' (fighting style)' : 'Fighting style', nodes: (b.style && SN.styles[b.style]) || [] },
      { id: 'innate', label: 'Innate skills', nodes: SN.innate.slice() },
    ];
  }
  /* default required moves = what the kit needs: every art move, every clan skill, Double Jump; weapon/style moves optional */
  const DEFAULT_MOVES = { art: 'all', clan: 'all', weapon: 0, style: 0, innate: 1 };
  function resolveMoves(b, sel) {
    const s = Object.assign({}, DEFAULT_MOVES, sel || b.treeMoves || {});
    const out = {};
    moveGroups(b).forEach((g) => { const v = s[g.id]; out[g.id] = Math.max(0, Math.min(g.nodes.length, v === 'all' ? g.nodes.length : Math.round(+v || 0))); });
    return out;
  }
  function movesCost(b, sel) { const m = resolveMoves(b, sel); return Object.values(m).reduce((a, n) => a + movesCostN(n), 0); }
  function treeCost(tree) { return BRK.reduce((a, k) => a + branchCost(k, (tree || {})[k] || 0), 0); }
  /* stat object of a tree allocation, in the site's convention (factors = 1 + bonus) */
  function treeStatObj(tree) {
    const t = tree || {}, o = {};
    BRK.forEach((k) => { const v = branchValue(k, t[k] || 0); if (!v) return; o[k] = BY[k].isRatio ? 1 + v : v; });
    return o;
  }
  function treeSummary(b) {
    const tree = E.treeOf(b), moves = resolveMoves(b), mc = movesCost(b), sc = treeCost(tree), B = budget(b.level);
    return { tree, moves, movesCost: mc, statCost: sc, spent: mc + sc, budget: B, left: B - mc - sc, groups: moveGroups(b) };
  }

  /* ---------------- stat totals ---------------- */
  const ADD_KEYS = new Set(['maxHealth', 'maxStamina', 'damageReduction', 'blockPoints', 'additionalDamage', 'lowHpDrf', 'combatRegen', 'combatRegenSec', 'pts']);
  const isFactor = (k) => !ADD_KEYS.has(k);
  const ZERO = () => ({ maxHealth: 0, maxHealthFactor: 0, maxStamina: 0, damageReduction: 0, damageReductionFactor: 0, blockPoints: 0, blockRegen: 0, healthRegen: 0, staminaRegen: 0, movementSpeedFactor: 0, runSpeedFactor: 0, attackSpeed: 0, additionalDamage: 0, lowHpDrf: 0, combatRegen: 0, combatRegenSec: 0, pts: 0 });
  function addStats(t, o, mult) {
    Object.entries(o || {}).forEach(([k, v]) => {
      if (typeof v !== 'number') return;
      const key = k === 'attackSpeedFactor' ? 'attackSpeed' : k;
      if (!(key in t)) return;
      t[key] += (key === 'attackSpeed' || isFactor(k) ? v - 1 : v) * (mult || 1);
    });
  }
  function itemStatObj(it) { return Object.assign({}, it.otherStats || {}, it.blockPoints ? { blockPoints: it.blockPoints } : {}, it.attackSpeedFactor ? { attackSpeedFactor: it.attackSpeedFactor } : {}); }
  const GAME_STAT = { maxHealth: 'Max Health', maxHealthFactor: 'Max Health Factor', maxStamina: 'Max Stamina',
    damageReduction: 'Damage Reduction', damageReductionFactor: 'Damage Reduction Factor', blockPoints: 'Block Points',
    blockRegen: 'Block Regen', healthRegen: 'Health Regen Speed', staminaRegen: 'Stamina Regen Speed',
    movementSpeedFactor: 'Movement Speed Factor', runSpeedFactor: 'Run Speed Factor', attackSpeedFactor: 'Attack Speed Factor' };
  /* ActiveToolStats: only the HELD toolbar item counts (weapon, Fighting Style tool or Clan Skills tool, one at a time). */
  function weaponStatObj(w, tier, refine) {
    const out = Object.assign({}, w.otherStats || {}, w.blockPoints ? { blockPoints: w.blockPoints } : {}, w.attackSpeedFactor ? { attackSpeedFactor: w.attackSpeedFactor } : {});
    const st = E.weaponStatsAt(w, tier || 1, refine || 0);
    const tiers = w.tierScaling && w.tierScaling.multipliers;
    const tm = tiers && tiers[st.tier] !== undefined ? tiers[st.tier] : 1;
    const refinements = w.refineScaling && w.refineScaling.multipliers;
    const rm = refinements && refinements[st.refine] !== undefined ? refinements[st.refine] : 1;
    const keys = w.refineStats || [];
    Object.keys(out).forEach((k) => {
      if (typeof out[k] !== 'number') return;
      const index = keys.indexOf(GAME_STAT[k]);
      const r = index === 0 ? rm : index > 0 ? 1 + (rm - 1) * (w.secondaryRefineShare ?? 0.5) : 1;
      out[k] = isFactor(k) ? 1 + (out[k] - 1) * tm * r : out[k] * tm * r;
    });
    return out;
  }
  /* clan stats + the Kamado passives the tank score uses (lowHpDrf: DRF added below 25 % HP; combatRegen: Regen Adrenal) */
  function clanStatObj(c, faction, clanMovesBought) {
    const o = Object.assign({}, c.otherStats || {}, { maxHealth: c.maxHealth || 0, maxStamina: c.maxStamina || 0 }, c.blockPoints ? { blockPoints: c.blockPoints } : {});
    if (c.lowHpDamageReductionFactor) o.lowHpDrf = c.lowHpDamageReductionFactor.add;
    const rg = c.inCombatRegen;
    if (rg && rg.races.includes(faction)) {
      const nodes = ((SN.clans[c.name] || []).filter((x) => !x.race || x.race.map((r) => r.toLowerCase()).includes(faction))).map((x) => x.name);
      const idx = nodes.indexOf(rg.skill);
      if (idx >= 0 && (clanMovesBought === undefined || clanMovesBought > idx)) { o.combatRegen = rg.healthRegen; o.combatRegenSec = Math.ceil(SM.fightSec / rg.cooldownSec) * rg.durationSec; }
    }
    return o;
  }
  /* PlayerProgression.GetEarnedStats sums every earned level of the build's side (Slayer or Demon ladder) */
  function progStatObj(b) {
    const side = b.faction === 'demon' ? 'demonProgress' : 'slayerProgress';
    const lvl = b.faction === 'demon' ? +b.demonProgress || 0 : +b.slayerProgress || 0;
    const levels = (D.progression.data[side] || {}).levels || {};
    const out = { maxHealth: 0, maxHealthFactor: 1, healthRegen: 1, maxStamina: 0 };
    for (let i = 1; i <= Math.min(4, lvl); i++) {
      const lv = levels[String(i)] || {};
      out.maxHealth += lv.maxHealth || 0;
      out.maxHealthFactor += (lv.maxHealthFactor || 1) - 1;
      out.healthRegen += (lv.healthRegen || 1) - 1;
      out.maxStamina += lv.maxStamina || 0;
    }
    return out;
  }
  const codeOnly = (x) => !!(x && x.codeOnly);
  /* summed stats of a build. opts.noTree: leave the skill-tree stats out (the optimizer adds them). */
  function statTotals(bIn, opts) {
    opts = opts || {};
    const b = E.normalizeBuild(bIn); const t = ZERO();
    const w = b.weapon && E.IDX.weapons[b.weapon]; if (w) addStats(t, weaponStatObj(w, b.tier, b.refine));
    E.equipSlots(b).forEach(({ n, tier }) => { const it = E.IDX.equipment[n]; if (it) addStats(t, itemStatObj(it), it.series ? E.seriesTierMult(tier) : 1); });
    const moves = resolveMoves(b);
    const c = b.clan && E.IDX.clans[b.clan]; if (c) addStats(t, clanStatObj(c, b.faction, moves.clan));
    const eqT = b.titles.filter(Boolean);
    eqT.forEach((n) => { const x = E.IDX.titles[n]; if (x) addStats(t, x.buffWhileEquipped); });
    const pass = C.titlePassiveMode === 'none' ? [] : C.titlePassiveMode === 'equippedOnly' ? eqT : [...new Set([...(b.unlockedTitles || []), ...eqT])];
    const cc = D.titles.codeCollection;
    // "every title unlocked": collection Max Health = the code total over all 112 titles (the site lists only part of them)
    const allCode = !!b.allTitlesCollection && cc && C.titlePassiveMode !== 'none';
    pass.forEach((n) => { const x = E.IDX.titles[n]; if (!x) return; if (allCode) { const p = Object.assign({}, x.passiveAlwaysOn); delete p.maxHealth; addStats(t, p); } else addStats(t, x.passiveAlwaysOn); });
    if (allCode) t.maxHealth += cc.maxHealthAllTitles - (b.includeCodeOnly ? 0 : cc.maxHealthCodeOnly);
    addStats(t, progStatObj(b));
    if (!opts.noTree) addStats(t, treeStatObj(E.treeOf(b)));
    return finish(t, w);
  }
  function finish(t, w) {
    const tm = w ? E.timingOf(w) : null; const asfMult = Math.max(1 + t.attackSpeed, 0.25);
    t.hitsPerSec = tm ? C.m1ChainHits / (tm.cycleSec / asfMult) : null;
    t.speedScore = (1 + t.movementSpeedFactor) * (t.hitsPerSec || 0);
    Object.assign(t, tankParts(t));
    return t;
  }
  /* Tank score (model on code values, see rules.survivalModel.notes) */
  function tankParts(t) {
    const hp = (SM.baseHealth + t.maxHealth) * (1 + t.maxHealthFactor);
    const d = Math.min(t.damageReductionFactor, 0.9);
    const ehpPlain = hp / (1 - d);
    const ehp = t.lowHpDrf ? hp * (0.75 / (1 - d) + 0.25 / (1 - Math.min(d + t.lowHpDrf, 0.9))) : ehpPlain;
    const regen = t.combatRegen ? SM.baseHealthRegenPerSec * hp * (1 + t.healthRegen + t.combatRegen) * t.combatRegenSec / (1 - d) : 0;
    const block = Math.max(Math.round(SM.baseBlockPoints + t.blockPoints), 1);
    const blockRate = (1 + t.blockRegen) / SM.blockRegenIntervalSec;
    const blockScore = SM.damagePerBlockPoint * (block + blockRate * SM.blockRefillSecPerFight);
    return { hp, ehpPlain, ehp, regenScore: regen, block, blockRate, blockScore, tankScore: ehp + regen + blockScore };
  }

  /* ---------------- exact skill-tree optimizer ----------------
     Branches are prefix-only, so an allocation = one node count per branch. Survival only depends on
     (Max Health, Health Regen) and (Block Points, Block Regen); AD, stamina and stamina regen score 0 for it.
     The search enumerates every count of the four defensive branches and, for each leftover budget, the
     lexicographically best AD / stamina / stamina-regen allocation: exact for both goals.
     tank:   max tank score, then AD, Max Stamina, Stamina Regen, then fewer points spent
     damage: max AD (the permanent M1 (base + AD) × ADF grows with AD), then tank score, stamina, stamina regen, fewer points */
  const DEF = ['maxHealth', 'healthRegen', 'blockPoints', 'blockRegen'], OTH = ['additionalDamage', 'maxStamina', 'staminaRegen'];
  function combos(keys) {
    let out = [{}];
    keys.forEach((k) => { const n = nodesOf(k), next = []; out.forEach((o) => { for (let i = 0; i <= n; i++) next.push(Object.assign({}, o, { [k]: i })); }); out = next; });
    return out.map((c) => ({ c, cost: keys.reduce((a, k) => a + branchCost(k, c[k]), 0) }));
  }
  const DEF_C = combos(DEF), OTH_C = combos(OTH).map((x) => Object.assign(x, { v: OTH.map((k) => branchValue(k, x.c[k])) }));
  const lexGt = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] > b[i] + 1e-9) return true; if (a[i] < b[i] - 1e-9) return false; } return false; };
  function tankOf(t0, c) {
    const t = Object.assign({}, t0);
    addStats(t, treeStatObj(c));
    return tankParts(t).tankScore;
  }
  /* b: build (its tree is ignored); opts: { goal: 'tank' | 'damage', moves } */
  function optimizeTree(bIn, opts) {
    opts = opts || {};
    const b = E.normalizeBuild(Object.assign({}, bIn, opts.moves ? { treeMoves: opts.moves } : {}));
    const goal = opts.goal === 'damage' ? 'damage' : 'tank';
    const B = budget(b.level), mc = movesCost(b), rem = B - mc;
    if (rem < 0) return { error: `The chosen moves cost ${mc} points, more than the ${B} points of level ${b.level}.`, budget: B, movesCost: mc };
    const t0 = statTotals(b, { noTree: true });
    // best AD / stamina / stamina-regen allocation for each leftover budget (prefix max over cost)
    const bestOth = Array(rem + 1).fill(null);
    OTH_C.forEach((x) => { if (x.cost > rem) return; const cur = bestOth[x.cost]; if (!cur || lexGt(x.v.concat([-x.cost]), cur.v.concat([-cur.cost]))) bestOth[x.cost] = x; });
    for (let i = 1; i <= rem; i++) { const a = bestOth[i - 1], c = bestOth[i]; if (a && (!c || lexGt(a.v.concat([-a.cost]), c.v.concat([-c.cost])))) bestOth[i] = a; }
    let best = null;
    if (goal === 'tank') {
      DEF_C.forEach((d) => {
        if (d.cost > rem) return;
        const o = bestOth[rem - d.cost]; const s = Math.round(tankOf(t0, d.c) * 1000) / 1000;
        const key = [s, ...o.v, -(d.cost + o.cost)];
        if (!best || lexGt(key, best.key)) best = { key, d, o };
      });
    } else {
      const bestDef = Array(rem + 1).fill(null);
      DEF_C.forEach((d) => { if (d.cost > rem) return; d.s = Math.round(tankOf(t0, d.c) * 1000) / 1000; const cur = bestDef[d.cost]; if (!cur || lexGt([d.s, -d.cost], [cur.s, -cur.cost])) bestDef[d.cost] = d; });
      for (let i = 1; i <= rem; i++) { const a = bestDef[i - 1], c = bestDef[i]; if (a && (!c || lexGt([a.s, -a.cost], [c.s, -c.cost]))) bestDef[i] = a; }
      OTH_C.forEach((o) => {
        if (o.cost > rem) return; const d = bestDef[rem - o.cost];
        const key = [o.v[0], d.s, o.v[1], o.v[2], -(d.cost + o.cost)];
        if (!best || lexGt(key, best.key)) best = { key, d, o };
      });
    }
    const tree = Object.assign({}, best.d.c, best.o.c);
    const spent = mc + best.d.cost + best.o.cost;
    return { goal, tree, moves: resolveMoves(b), explicitMoves: !!opts.moves, budget: B, movesCost: mc, statCost: best.d.cost + best.o.cost, spent, left: B - spent };
  }
  /* writes an optimized tree into a build (the moves too when they were chosen explicitly; otherwise the
     build keeps following the default "what the kit needs" so a later weapon / clan change stays consistent) */
  function applyTree(b, r) { E.setTree(b, r.tree); if (r.explicitMoves) b.treeMoves = Object.assign({}, r.moves); return b; }

  /* Fast exact tank score of a stat vector with the best tree for `pts` leftover points (used inside the
     full-build search: pairs (MH, HR) x (BP, BRg), block part prefix-maxed over cost). */
  const AB = combos(['maxHealth', 'healthRegen']).map((x) => Object.assign(x, { mh: branchValue('maxHealth', x.c.maxHealth), hr: branchValue('healthRegen', x.c.healthRegen) })).sort((a, b) => a.cost - b.cost);
  const CD = combos(['blockPoints', 'blockRegen']).map((x) => Object.assign(x, { bp: branchValue('blockPoints', x.c.blockPoints), br: branchValue('blockRegen', x.c.blockRegen) })).sort((a, b) => a.cost - b.cost);
  const AB_COST = Float64Array.from(AB, (x) => x.cost), AB_MH = Float64Array.from(AB, (x) => x.mh), AB_HR = Float64Array.from(AB, (x) => x.hr);
  const CD_COST = Float64Array.from(CD, (x) => x.cost), CD_BP = Float64Array.from(CD, (x) => x.bp), CD_BR = Float64Array.from(CD, (x) => x.br);
  const blockPre = new Float64Array(CD.length);
  function bestTankScore(t, pts) {
    if (pts < 0) return -Infinity;
    const d = Math.min(t.damageReductionFactor, 0.9), dl = Math.min(d + (t.lowHpDrf || 0), 0.9);
    const K = t.lowHpDrf ? 0.75 / (1 - d) + 0.25 / (1 - dl) : 1 / (1 - d);
    const perPt = SM.damagePerBlockPoint, refill = perPt * SM.blockRefillSecPerFight / SM.blockRegenIntervalSec, bp0 = SM.baseBlockPoints + t.blockPoints, br0 = 1 + t.blockRegen;
    let mx = -Infinity;
    for (let i = 0; i < CD.length; i++) {
      const s = perPt * Math.max(Math.round(bp0 + CD_BP[i]), 1) + refill * (br0 + CD_BR[i]);
      if (s > mx) mx = s; blockPre[i] = mx;
    }
    const mhf = 1 + t.maxHealthFactor, mh0 = SM.baseHealth + t.maxHealth;
    const rg = t.combatRegen ? SM.baseHealthRegenPerSec * t.combatRegenSec / (1 - d) : 0, hr0 = 1 + t.healthRegen + (t.combatRegen || 0);
    let best = -Infinity, j = CD.length - 1;
    for (let i = 0; i < AB.length; i++) {
      const c = AB_COST[i]; if (c > pts) break;
      while (j >= 0 && CD_COST[j] > pts - c) j--;
      if (j < 0) break;
      const hp = (mh0 + AB_MH[i]) * mhf;
      const s = hp * K + rg * hp * (hr0 + AB_HR[i]) + blockPre[j];
      if (s > best) best = s;
    }
    return best;
  }
  const ASSUMPTIONS = [
    'Max HP = (75 + ΣMax Health) × (1 + ΣMax Health Factor); 75 = gameSettings.BaseStats.Health. How the factor is applied runs on the server (assumption).',
    'EHP = HP ÷ (1 − ΣDamage Reduction Factor), DRF additive. Kamado: the last 25 % of HP uses DRF + 10 %. Flat Damage Reduction is not counted.',
    'Regen: normal regen stops in combat, so only Kamado Regen Adrenal windows count (demon only, 7 s every 45 s = 14 s in a 60 s fight) at 1 % of max HP/s × (1 + ΣHealth Regen Speed + 0.14) ÷ (1 − DRF).',
    'Block: round(5 + ΣBlock Points) points + refill during 20 s per fight (1 point every 1.7 ÷ (1 + ΣBlock Regen) s), 5.5 damage per point (median of 128 hits, mastery 400, attacker with 0 AD).',
    'Stamina, stamina regen and AD score 0 for survival: tie-breakers only. Only the held item’s stats count (block = weapon held).',
  ];
  window.PS2Survival = { TREE_LABEL, DEFAULT_MOVES, ASSUMPTIONS, branches: BR, nodesOf, branchValue, branchCost, nodeCost, ruleOf, movesCostN, budget, moveGroups, resolveMoves, movesCost, treeCost, treeStatObj, treeSummary,
    ZERO, addStats, itemStatObj, weaponStatObj, clanStatObj, progStatObj, statTotals, tankParts, optimizeTree, applyTree, bestTankScore, codeOnly };
  window.PS2SurvivalFactory = initSurvival;
})();

