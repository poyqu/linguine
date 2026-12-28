// Two-slot leader tiers (rework, Dec 11 2026; plan agreed with Paul, see docs/Team Search/Two-Slot Tiers.md).
// Story mode only: mean win rate over the 42 EXTREME chapters, leaders at the season cap (S1 15, S2 20).
//   T (team)    = the best team found around the card in which the card PULLS ITS WEIGHT: the team must beat the same
//                 two partners with a plain filler card in its place. Partners come from the strong pool, the
//                 card's known teams and the condition LINKER (tags / statuses / elements it needs or provides);
//                 both partner slots are searched, then supporter sets for the best team.
//   G (general) = mean win rate in K random strong teams (partners from the frozen strong pool), fixed supporters.
// Grades: fixed lines in tiers/rate2_lines.json (made once from the first full run, same share per letter as the
// old list); a run never moves them.
//   node tiers/rate2.js                    all cards -> tiers/rate2.json
//   CARDS=319,5,334 node tiers/rate2.js    only these cards (test)        QUICK=1  smaller search
//   SHARD=3/20 node tiers/rate2.js         every 20th card from #3 -> tiers/rate2_part3.json (GitHub)
//   MERGE=1 node tiers/rate2.js            parts -> rate2.json (+ lines on the first run)
//   SALT=1                                 other battle seeds (the two-run stability check)
//   LINKS=1 node tiers/rate2.js            only print the linker coverage report
//   SETTLE=1                               no search: measure every stored team (rate2_best.json) with its own
//                                          supporters at n 120 (n 400 near a line), keep the best; G from rate2_g.json
//   DUO=1                                  the core of the settled best team (rate2_best.json, first entry): each
//                                          partner kept alone with 12 random strong third cards -> rate2_duo.json
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");
const fs = require("fs"), path = require("path"), vm = require("vm"), crypto = require("crypto");
const ROOT = path.join(__dirname, "..");
const SUPP = [739, 777, 633];                         // the general slot's fixed supporters (same as tiers.js)
const Q = !!process.env.QUICK, SALT = Number(process.env.SALT || 0), SETTLE = !!process.env.SETTLE, DUO = !!process.env.DUO;
const P = Q ? { K: 12, nG: 2, nS: 1, nF: 2, top: 6, nFin: 4, nEnd: 6, rounds: 1, strong: 15, links: 10, supp: 8 }
            : { K: 40, nG: 4, nS: 2, nF: 4, top: 8, nFin: 24, nEnd: 80, nNear: 160, near: 0.1, nSet: 120, nSetNear: 400, nThird: 12, nDuo: 24, rounds: 2, strong: 30, links: 25, supp: 24 };
const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch (e) { return null; } };

function engine() {
  const ctx = { console }; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "lab_engine.js"), "utf8") + "\n;globalThis.Sim=Sim;globalThis.applyPlayerLevel=applyPlayerLevel;globalThis.defHasTag=defHasTag;", ctx);
  vm.runInContext(`todayOrd=()=>${Number(process.env.TIER_DATE || 20261101)};`, ctx);   // date-limited abilities rated outside their window
  return ctx;
}

// ---------------------------------------------------------------- worker: score teams
if (!isMainThread) {
  const ctx = engine();
  const RAW = rd("cards.json").leaders, C = {};
  for (const k in RAW) C[k] = Object.assign({ id: +k }, RAW[k]);
  const ED = rd("enemy_decks.json"), CH = Object.keys(ED).map(k => ({ k, ed: ED[k], cap: k.startsWith("S2") ? 20 : 15 }));
  const cp = d => d.map(x => x && Object.assign({}, x));
  parentPort.on("message", ({ jobs }) => {
    parentPort.postMessage(jobs.map(({ k, t, s, n, per }) => {
      const h = t.slice().sort((a, b) => a - b).concat([-1], s).reduce((a, x) => (a * 1009 + x + 7) >>> 0, 7 + SALT * 7777);
      let w = 0, tot = 0; const pc = per ? [] : null;
      for (let ci = 0; ci < CH.length; ci++) {
        const c = CH[ci], A = t.map(id => ctx.applyPlayerLevel(C[id], c.cap)).concat(s.map(id => Object.assign({}, C[id])));
        let cw = 0;
        for (let r = 0; r < n; r++) { const S = new ctx.Sim((h + ci * 131 + r * 104729) >>> 0, null, true); S.run(cp(A), cp(c.ed)); if (S.winner === 0) cw++; }
        w += cw; tot += n; if (pc) pc.push(cw / n);
      }
      return { k, v: w / tot, pc };
    }));
  });
  return;
}

// ---------------------------------------------------------------- main
{ const os = require("os"); try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) {} }
const t0 = Date.now(), log = m => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s] ${m}`);
const RAW = rd("cards.json").leaders;
// unavailable.json (hand-written Aug 2026) also lists 20 cards players can get: Season 1 story rewards, the Soundtrack
// DLC skins and the Anti-Gambling Hat. Rated since Dec 12 (Paul asked why they had no tier). 635 Censored too: a normal S1 EXTREME story reward (UR) in v207, not broken.
const RATE_ANYWAY = [506, 510, 635, 531, 541, 545, 561, 565, 570, 581, 594, 598, 599, 600, 601, 615, 616, 617, 645, 646, 647];
const UNAV = new Set((rd("unavailable.json") || []).concat([686]).filter(id => !RATE_ANYWAY.includes(id)));
const IDS = Object.keys(RAW).map(Number).filter(id => !UNAV.has(id) && !RAW[id].copy_of);   // shop workers take the grade of the card they copy (build_lab.py)
const ctx = engine();
let NW = 0, workers = [];
const startWorkers = () => { NW = Math.max(2, require("os").cpus().length - (process.env.CI ? 0 : 2)); workers = [...Array(NW)].map(() => new Worker(__filename)); };
let KEY = 1, BATTLES = 0;
const cache = new Map();                                    // team+supp+n -> score (each card's search reuses it)
const tk = (t, s, n) => t.slice().sort((a, b) => a - b).join(",") + "|" + s.join(",") + "|" + n;
async function evalTeams(list) {                            // list: [{t, s, n, per}] -> scores
  const todo = [], out = new Array(list.length);
  list.forEach((x, i) => { const k = tk(x.t, x.s, x.n); if (cache.has(k) && !x.per) out[i] = cache.get(k); else todo.push(i); });
  if (todo.length) {
    const jobs = todo.map(i => ({ k: KEY++, i, t: list[i].t, s: list[i].s, n: list[i].n, per: !!list[i].per })), chunks = [...Array(NW)].map(() => []);
    jobs.forEach((j, x) => chunks[x % NW].push(j));
    const rs = await Promise.all(workers.map((w, x) => chunks[x].length ? new Promise(res => { w.once("message", res); w.postMessage({ jobs: chunks[x] }); }) : []));
    const m = new Map(rs.flat().map(r => [r.k, r]));
    for (const j of jobs) { const r = m.get(j.k); out[j.i] = j.per ? r : r.v; cache.set(tk(j.t, j.s, j.n), r.v); BATTLES += j.n * 42; }
  }
  return out;
}
// deterministic per-card RNG (same card -> same random partners every run)
const rng = seed => () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

// ---------------------------------------------------------------- the condition linker
const ALLY_TAG = /ally|allies|leader|side|per_ally|_with_tag|fallen/;
// these touch allies but need no particular partner (whole-team buffs, ally counts, draws): listed, not linked
const GENERIC = /^(draw_supporter|draw_supporter_or_penalty|gain_stat_all_allies|inflict_status_all_allies|lose_stat_all_allies|ctx_is_ally|allies_count_at_most|allies_count_at_least|gain_stat_per_ally_alive|any_leader_level_equals)$/;
const ALLY_STATUS = /^(ally_has_status|allies_all_have_status|any_leader_has_status|ally_status_count_above|leader_with_tag_and_status|draw_supporter_per_leader_with_status|gain_stat_per_leader_with_status|fallen_has_status|inflict_status_allies_with_any_status|gain_stat_allies_with_status)$/;
const SUPP_TAG = /^(drawn_card_has_tag|ctx_card_has_tag|ctx_card_has_any_tag|draw_supporter_tag_chain|draw_supporter_with_tag_status)$/;
const ENEMY_ONLY = /^(enemy_|enemies_|target_|attacker_|all_enemies|opp_|incoming_|damage_|ctx_is_enemy)/;
const SELF_ONLY = /^(self_|turn_|random_|chance_|date_|ctx_amount|ctx_flag|ctx_is_self|ctx_not_self|ctx_stat|ctx_status|ctx_hp|last_turn_|no_supporters|total_leaders|any_of|all_of|not_cond|conditional|latched|on_pick|schedule|multi_effect)/;
function walk(o, f) { if (Array.isArray(o)) o.forEach(x => walk(x, f)); else if (o && typeof o === "object") { f(o); for (const k in o) walk(o[k], f); } }
const NEEDS = {}, INFL = {}, SNEEDS = {}, COVER = { mapped: {}, generic: {}, unmapped: {} };
for (const id of IDS) {
  const nd = [], inf = new Set(), sn = [];
  const pairs = [];                                         // an ability object carries its condition AND its effect
  walk(RAW[id].abilities, o => {
    if (typeof o.condition === "string" && o.condition) pairs.push([o.condition, o.cond_params || o.params || {}]);
    if (typeof o.effect === "string" && o.effect) pairs.push([o.effect, o.params || {}]);
  });
  for (const [nm, p] of pairs) {
    const tags = [].concat(p.tags || [], p.tag ? [p.tag] : []).filter(Boolean).map(t => String(t).toLowerCase());
    let used = false;
    if (SUPP_TAG.test(nm) && tags.length) { tags.forEach(t => sn.push(t)); used = true; }
    else if (tags.length && ALLY_TAG.test(nm)) { tags.forEach(t => nd.push({ kind: "tag", key: t })); used = true; }
    if (ALLY_STATUS.test(nm) && p.status_id != null) { nd.push({ kind: "status", key: String(p.status_id) }); used = true; }
    if (nm === "ally_element_is" && p.element != null) { nd.push({ kind: "element", key: String(p.element) }); used = true; }
    if (/^inflict_status/.test(nm) && p.status_id != null) inf.add(String(p.status_id));
    const bucket = used ? COVER.mapped : GENERIC.test(nm) ? COVER.generic : (/ally|allies|leader|side|supporter|drawn|fallen/.test(nm) && !ENEMY_ONLY.test(nm) && !SELF_ONLY.test(nm)) ? COVER.unmapped : null;
    if (bucket) bucket[nm] = (bucket[nm] || 0) + 1;
  }
  if (nd.length) NEEDS[id] = nd; if (sn.length) SNEEDS[id] = [...new Set(sn)]; INFL[id] = inf;
}
const provides = (x, n) => n.kind === "tag" ? ctx.defHasTag(RAW[x], n.key) : n.kind === "status" ? INFL[x].has(n.key) : String(RAW[x].element) === n.key;
const linkCache = new Map();
function links(c) {                                         // cards c needs + cards that need what c has
  if (linkCache.has(c)) return linkCache.get(c);
  const out = new Map();
  for (const n of NEEDS[c] || []) for (const x of IDS) if (x !== c && provides(x, n)) out.set(x, `${n.kind}:${n.key}`);
  for (const x in NEEDS) if (+x !== c) for (const n of NEEDS[x]) if (provides(c, n)) { out.set(+x, `${n.kind}:${n.key}`); break; }
  linkCache.set(c, out); return out;
}

// ---------------------------------------------------------------- strong pool, fillers, known teams (frozen in rate2_pool.json)
function poolFile() {
  const f = path.join(__dirname, "rate2_pool.json");
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
  // made once from the old tier run's universality; kept until someone deletes it on purpose (then every G changes)
  const TI = rd("tiers/tiers.json").story.cards, br = id => (TI[id] ? TI[id].breadth : 0);
  const by = IDS.slice().sort((a, b) => br(b) - br(a));
  const med = by.slice(Math.floor(by.length * 0.45), Math.floor(by.length * 0.6)).filter(id => !NEEDS[id] && !SNEEDS[id]);
  const fill = med.filter((_, i) => i % Math.max(1, Math.floor(med.length / 4)) === 0).slice(0, 4);
  const res = { made: new Date().toISOString(), strong: by.slice(0, 48), fillers: fill };
  fs.writeFileSync(f, JSON.stringify(res, null, 1)); return res;
}
function knownTeams() {
  if (process.env.CI) { const k = rd("tiers/knownteams.json"); if (k) return k; }   // GitHub: shipped by ci_sync.py
  const out = [], add = (t, s) => { if (Array.isArray(t) && t.length === 3 && t.every(id => IDS.includes(id)) && new Set(t).size === 3) out.push({ t: t.slice(), s: (s || []).filter(x => RAW[x]).slice(0, 4) }); };
  const ov = rd("overall_teams.json"); if (ov) for (const k of ["s1", "s2", "both"]) (ov[k] || []).forEach(x => add(x.team, x.supp));
  for (const f of ["s1_recommended.json", "s2_recommended.json"]) { const d = rd(f); if (d) for (const ch in d) for (const m of ["hard", "normal"]) if (d[ch][m]) add(d[ch][m].team, d[ch][m].supp); }
  const b = rd(path.join("..", "linguine-repo", "builds.json")) || rd("builds.json"); if (b) b.forEach(x => add(x.leaders, x.supporters || x.supp));
  return out;
}
function suppCandidates() {                                 // the best supporter abilities (one card each) + what the recommended teams use
  const ST = rd("tiers/supp_tiers.json"), out = [], seenAb = new Set();
  if (ST) for (const [id, v] of Object.entries(ST.cards).sort((a, b) => b[1].d - a[1].d)) {
    if (!RAW[id] || UNAV.has(+id)) continue; const ab = JSON.stringify(RAW[id].supporter); if (seenAb.has(ab)) continue;
    seenAb.add(ab); out.push(+id); if (out.length >= P.supp) break;
  }
  const cnt = {}; for (const k of KNOWN) for (const s of k.s) cnt[s] = (cnt[s] || 0) + 1;
  Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(([s]) => { if (!out.includes(+s)) out.push(+s); });
  return out;
}

let POOL, KNOWN, SCAND, BEST = {}, LINES = null;
// rate2_best.json: the best teams earlier runs found per card ({id: [{t: [a, b], s: [supp]}]}, newest first, up to 3).
// Every run re-tests them next to its own search, so a good team once found is never lost to search noise.
const loadBest = () => rd("tiers/rate2_best.json") || {};
// ---------------------------------------------------------------- per card
// what a card ADDS: log-odds of the team with it minus log-odds of the same two partners with a plain filler in its
// slot (mean of the first two fillers, same supporters). Log-odds so a +5 near 95% counts like a big gain near 50%.
const lg = p => { p = Math.min(0.99, Math.max(0.01, p)); return Math.log(p / (1 - p)); };
async function fillerVals(pairs, s, n) {                    // [[a,b]] -> mean filler-team score per pair
  const F = POOL.fillers.slice(0, 2), v = await evalTeams(pairs.flatMap(([a, b]) => F.map(f => ({ t: [f, a, b], s, n }))));
  return pairs.map((_, i) => (v[2 * i] + v[2 * i + 1]) / 2);
}
async function adds(c, pairs, s, n) {                       // -> [{a, b, v, f, d}]
  const v = await evalTeams(pairs.map(([a, b]) => ({ t: [c, a, b], s, n }))), f = await fillerVals(pairs, s, n);   // never in parallel: workers answer with once()
  return pairs.map(([a, b], i) => ({ a, b, v: v[i], f: f[i], d: lg(v[i]) - lg(f[i]) }));
}
// T search objective: what the card adds, but only in a team worth playing (50%+ with the card)
const obj = x => x.d - (x.v >= 0.5 ? 0 : 10);   // strict (Dec 28 2026): with -1, teams going from 1% to 8% wins beat real ones
async function rateCard(c) {
  const FILL = POOL.fillers, R = rng(c * 2654435761 >>> 0);
  // G: what it adds on average to K random partner pairs from the strong pool (fixed supporters)
  const pool = POOL.strong.filter(x => x !== c && !FILL.includes(x)), gp = [];
  while (gp.length < P.K) { const a = pool[Math.floor(R() * pool.length)], b = pool[Math.floor(R() * pool.length)]; if (a !== b) gp.push([a, b]); }
  const gr = await adds(c, gp, SUPP, P.nG);
  const G = gr.reduce((a, x) => a + x.d, 0) / gr.length, Gv = gr.reduce((a, x) => a + x.v, 0) / gr.length;
  // T: candidates = strong pool + linked cards + partners from known teams
  const L = links(c), linkList = [...L.keys()].filter(x => !FILL.includes(x));
  const gOf = x => (POOL.strong.indexOf(x) >= 0 ? 100 - POOL.strong.indexOf(x) : 0);
  const cand = [...new Set([...POOL.strong.slice(0, P.strong), ...linkList.sort((a, b) => gOf(b) - gOf(a)).slice(0, P.links),
    ...KNOWN.filter(k => k.t.includes(c)).flatMap(k => k.t)])].filter(x => x !== c && !FILL.includes(x));
  const seeds = [];
  KNOWN.filter(k => k.t.includes(c)).forEach(k => seeds.push(k.t.filter(x => x !== c)));
  const st = POOL.strong.filter(x => x !== c);
  seeds.push([st[0], st[1]]);
  const lk = linkList.slice(0, 3); lk.forEach(l => seeds.push([l, st.find(x => x !== l)]));
  if (lk.length >= 2) seeds.push([lk[0], lk[1]]);
  gr.slice().sort((x, y) => obj(y) - obj(x)).slice(0, 2).forEach(x => seeds.push([x.a, x.b]));   // best random pairs
  const seen = new Map(), key2 = (a, b) => (a < b ? a + "," + b : b + "," + a);
  const score = async pairs => { const todo = [], ks = new Set();
    for (const [a, b] of pairs) { const k = key2(a, b); if (a !== b && a !== c && b !== c && !seen.has(k) && !ks.has(k)) { ks.add(k); todo.push([a, b]); } }
    (await adds(c, todo, SUPP, P.nS)).forEach(x => seen.set(key2(x.a, x.b), x)); };
  await score(seeds);
  const bestOf = () => [...seen.values()].sort((x, y) => obj(y) - obj(x))[0];
  let best = bestOf();
  for (let r = 0; r < P.rounds; r++) for (const slot of [0, 1]) {
    const keep = slot === 0 ? best.b : best.a;
    await score(cand.filter(x => x !== keep).map(x => [x, keep]));
    best = bestOf();
  }
  // re-measure the top teams with more battles, keep the best
  const top = [...seen.values()].sort((x, y) => obj(y) - obj(x)).slice(0, P.top).map(x => [x.a, x.b]);
  const stored = (BEST[c] || []).filter(x => x.t.every(y => RAW[y] && !UNAV.has(y) && y !== c));
  for (const x of stored) if (!top.some(([a, b]) => key2(a, b) === key2(x.t[0], x.t[1]))) top.push(x.t.slice());
  const re = await adds(c, top, SUPP, P.nFin);
  re.sort((x, y) => obj(y) - obj(x));
  const bt = re[0];
  // supporters for that team (chosen on the team's own win rate): each candidate alone, then pairs of the best 5
  const sc = [...new Set([...SCAND, ...(SNEEDS[c] || []).flatMap(t => IDS.filter(x => ctx.defHasTag(RAW[x], t)).slice(0, 6)), ...KNOWN.filter(k => k.t.includes(c)).flatMap(k => k.s)])];
  const sets = [SUPP, ...sc.map(x => [x])];
  for (const x of stored) if (key2(x.t[0], x.t[1]) === key2(bt.a, bt.b) && x.s.length && !sets.some(y => y.join() === x.s.join())) sets.push(x.s.slice());
  const sv = await evalTeams(sets.map(s => ({ t: [c, bt.a, bt.b], s, n: P.nS })));
  const ord = sets.map((s, i) => ({ s, v: sv[i] })).sort((x, y) => y.v - x.v);
  const singles = ord.filter(o => o.s.length === 1).slice(0, 5).map(o => o.s[0]), sp = [];
  for (let i = 0; i < singles.length; i++) for (let j = i + 1; j < singles.length; j++) sp.push([singles[i], singles[j]]);
  const pv = await evalTeams(sp.map(s => ({ t: [c, bt.a, bt.b], s, n: P.nS })));
  sp.forEach((s, i) => ord.push({ s, v: pv[i] })); ord.sort((x, y) => y.v - x.v);
  const sTop = ord.slice(0, 3).map(o => o.s);
  const sFin = await evalTeams(sTop.map(s => ({ t: [c, bt.a, bt.b], s, n: P.nFin })));
  const sBest = sTop[sFin.indexOf(Math.max(...sFin))];
  // final: best team + supporters vs the same with a filler, many battles; chapters cleared at 90%+
  let [end] = await evalTeams([{ t: [c, bt.a, bt.b], s: sBest, n: P.nEnd, per: true }]);
  let [fEnd] = await fillerVals([[bt.a, bt.b]], sBest, P.nEnd);
  let T = lg(end.v) - lg(fEnd), nUsed = P.nEnd;
  // close to a grade line: measure again with more battles (bigger n includes the first battles: same seeds 0..n-1)
  if (LINES && P.nNear && LINES.T.some(x => Math.abs(T - x) < P.near)) {
    [end] = await evalTeams([{ t: [c, bt.a, bt.b], s: sBest, n: P.nNear, per: true }]);
    [fEnd] = await fillerVals([[bt.a, bt.b]], sBest, P.nNear);
    T = lg(end.v) - lg(fEnd); nUsed = P.nNear;
  }
  return { T: +T.toFixed(3), G: +G.toFixed(3), team: [bt.a, bt.b], supp: sBest, v: +end.v.toFixed(4), f: +fEnd.toFixed(4),
    Gv: +Gv.toFixed(4), clears: end.pc.filter(x => x >= 0.9).length, rider: T <= 0, link: L.get(bt.a) || L.get(bt.b) || null, cand: cand.length, tried: seen.size, n: nUsed };
}

// SETTLE: the stored teams decide T. Every stored team is measured with its own supporters and many battles, so the
// pick no longer depends on which team a short test happened to favour; G comes from the averaged search runs.
async function settleCard(c) {
  const F = POOL.fillers.slice(0, 2), Gx = GIN[c];
  const cands = (BEST[c] || []).filter(x => x.t.length === 2 && x.t.every(y => RAW[y] && !UNAV.has(y) && y !== c));
  const meas = async (list, n) => {
    const r = await evalTeams(list.map(x => ({ t: [c, ...x.t], s: x.s, n, per: true })));
    const fv = await evalTeams(list.flatMap(x => F.map(f => ({ t: [f, ...x.t], s: x.s, n }))));
    return list.map((x, i) => { const f = (fv[2 * i] + fv[2 * i + 1]) / 2; return { x, end: r[i], f, d: lg(r[i].v) - lg(f), v: r[i].v }; });
  };
  let res = (await meas(cands, P.nSet)).sort((a, b) => obj(b) - obj(a)), w = res[0], n = P.nSet;
  if (LINES && LINES.T.some(l => Math.abs(w.d - l) < P.near)) { [w] = await meas([w.x], P.nSetNear); n = P.nSetNear; }
  const L = links(c);
  return { T: +w.d.toFixed(3), G: Gx.G, team: w.x.t.slice(), supp: w.x.s.slice(), v: +w.v.toFixed(4), f: +w.f.toFixed(4), Gv: Gx.Gv,
    clears: w.end.pc.filter(x => x >= 0.9).length, rider: w.d <= 0, link: L.get(w.x.t[0]) || L.get(w.x.t[1]) || null,
    cand: cands.length, tried: cands.length, n, others: res.slice(1).map(y => ({ t: y.x.t, s: y.x.s, d: +y.d.toFixed(3) })) };
}
let GIN = {};
// DUO: is the best team really a trio, or the card + one partner + any good card? Keep one partner, put K random
// strong cards in the third slot (same supporters), compare with a plain card in the card's slot (same thirds).
async function duoCard(c) {
  const b = BEST[c] && BEST[c][0]; if (!b) return null;
  const F = POOL.fillers.slice(0, 2), R = rng((c * 40503 + 17) >>> 0), [pa, pb] = b.t, s = b.s;
  const pool = POOL.strong.filter(x => x !== c && x !== pa && x !== pb && !F.includes(x)), th = [];
  while (th.length < P.nThird) { const x = pool[Math.floor(R() * pool.length)]; if (!th.includes(x)) th.push(x); }
  const out = {};
  for (const p of [pa, pb]) {
    const v = await evalTeams(th.map(x => ({ t: [c, p, x], s, n: P.nDuo })));
    const f = await evalTeams(th.flatMap(x => F.map(y => ({ t: [y, p, x], s, n: P.nDuo }))));
    const mv = v.reduce((a, x) => a + x, 0) / v.length, mf = f.reduce((a, x) => a + x, 0) / f.length;
    out[p] = { v: +mv.toFixed(4), f: +mf.toFixed(4), d: +(lg(mv) - lg(mf)).toFixed(3) };
  }
  const key = out[pa].v >= out[pb].v ? pa : pb, other = key === pa ? pb : pa;
  return { team: b.t, supp: s, key, other, kv: out[key].v, kf: out[key].f, kd: out[key].d, ov: out[other].v, od: out[other].d, thirds: th };
}

// ---------------------------------------------------------------- grades
const LET = ["S", "A", "B", "C", "D"], SHARE = [0.036, 0.128, 0.36, 0.67];   // cumulative share above each line (old list, Dec 10)
function makeLines(cards) {
  const lines = {};
  for (const k of ["T", "G"]) { const v = Object.values(cards).map(x => x[k]).sort((a, b) => b - a); lines[k] = SHARE.map(s => v[Math.min(v.length - 1, Math.floor(s * v.length))]); }
  return lines;
}
const grade = (v, ln) => LET[ln.findIndex(x => v >= x) < 0 ? 4 : ln.findIndex(x => v >= x)];

(async () => {
  if (process.env.LINKS) {
    log(`linker: ${Object.keys(NEEDS).length} cards need something on an ally, ${Object.keys(SNEEDS).length} check supporter tags`);
    log("mapped: " + Object.entries(COVER.mapped).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", "));
    log("team-wide, no partner needed: " + Object.entries(COVER.generic).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", "));
    log("NOT mapped (ally/supporter related): " + (Object.entries(COVER.unmapped).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ") || "none"));
    process.exit(0);
  }
  if (process.env.KNOWN_OUT) { fs.writeFileSync(path.join(__dirname, "knownteams.json"), JSON.stringify(knownTeams())); log("knownteams.json written"); process.exit(0); }
  if (process.env.MERGE) {
    const parts = fs.readdirSync(__dirname).filter(f => /^rate2_part\d+\.json$/.test(f)), cards = {};
    for (const f of parts) Object.assign(cards, JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8")).cards);
    if (DUO) { fs.writeFileSync(path.join(__dirname, "rate2_duo.json"), JSON.stringify({ generated: new Date().toISOString(), params: P, parts: parts.length, cards })); log(`rate2_duo.json: ${Object.keys(cards).length} cards`); process.exit(0); }
    return finish(cards, parts.length);
  }
  POOL = poolFile(); KNOWN = knownTeams(); SCAND = suppCandidates(); BEST = loadBest(); LINES = rd("tiers/rate2_lines.json"); startWorkers();
  if (SETTLE) GIN = rd("tiers/rate2_g.json");
  let ids = process.env.CARDS ? process.env.CARDS.split(",").map(Number) : IDS;
  const sh = process.env.SHARD ? process.env.SHARD.split("/").map(Number) : null;
  if (sh) ids = ids.filter((_, i) => i % sh[1] === sh[0]);
  log(`${ids.length} cards, ${NW} workers, SALT ${SALT}${Q ? ", QUICK" : ""}; pool ${POOL.strong.length}, fillers ${POOL.fillers}, known teams ${KNOWN.length}, supporter candidates ${SCAND.length}`);
  const cards = {};
  for (const c of ids) {
    const a = Date.now();
    if (DUO) { const d = await duoCard(c); if (d) { cards[c] = d; log(`${c} ${RAW[c].name.slice(0, 40)}: key ${d.key} ${(d.kv * 100).toFixed(0)}% (plain ${(d.kf * 100).toFixed(0)}%), other ${d.other} ${(d.ov * 100).toFixed(0)}%  ${((Date.now() - a) / 1000).toFixed(0)}s`); } continue; }
    cards[c] = SETTLE ? await settleCard(c) : await rateCard(c);
    const x = cards[c];
    log(`${c} ${RAW[c].name.slice(0, 40)}: T ${x.T.toFixed(2)} (${(x.v * 100).toFixed(0)}% vs ${(x.f * 100).toFixed(0)}% with a filler${x.rider ? ", rider" : ""}, clears ${x.clears}, with ${x.team.join("+")} supp ${x.supp.join("+")}${x.link ? ", " + x.link : ""}, ${x.tried} tried) G ${x.G.toFixed(2)} (${(x.Gv * 100).toFixed(0)}%)  ${((Date.now() - a) / 1000).toFixed(0)}s`);
  }
  log(`${(BATTLES / 1e6).toFixed(1)}M battles`);
  if (DUO && !sh) { fs.writeFileSync(path.join(__dirname, process.env.CARDS ? "rate2_duo_test.json" : "rate2_duo.json"), JSON.stringify({ generated: new Date().toISOString(), params: P, cards })); log("duo saved"); process.exit(0); }
  if (sh) { fs.writeFileSync(path.join(__dirname, `rate2_part${sh[0]}.json`), JSON.stringify({ cards })); log("part saved"); process.exit(0); }
  finish(cards, 1);
})();

function finish(cards, parts) {
  const lf = path.join(__dirname, "rate2_lines.json"), full = Object.keys(cards).length >= IDS.length * 0.95;
  let lines = rd("tiers/rate2_lines.json");
  if (!lines && full) { lines = makeLines(cards); fs.writeFileSync(lf, JSON.stringify({ made: new Date().toISOString(), share: SHARE, ...lines }, null, 1)); log("grade lines made: " + JSON.stringify(lines)); }
  if (!lines) lines = makeLines(cards);                     // test runs: lines from this run only, not saved
  for (const c in cards) { const x = cards[c]; x.grade = grade(x.T, lines.T) + grade(x.G, lines.G); }
  const best = rd("tiers/rate2_best.json") || {};
  const tkey = y => y.t.slice().sort().join() + "|" + y.s.slice().sort().join();
  for (const c in cards) { const x = cards[c], me = { t: x.team, s: x.supp };
    const rest = x.others ? x.others.map(y => ({ t: y.t, s: y.s })) : (best[c] || []);
    best[c] = [me, ...rest.filter(y => tkey(y) !== tkey(me))].slice(0, 6); delete x.others; }
  fs.writeFileSync(path.join(__dirname, process.env.CARDS ? "rate2_best_test.json" : "rate2_best.json"), JSON.stringify(best));
  const out = { generated: new Date().toISOString(), salt: SALT, quick: Q, params: P, supp: SUPP, parts, lines: { T: lines.T, G: lines.G }, cards };
  const f = process.env.OUT || (process.env.CARDS ? "rate2_test.json" : SALT ? `rate2_salt${SALT}.json` : "rate2.json");
  fs.writeFileSync(path.join(__dirname, f), JSON.stringify(out));
  const cnt = {}; for (const c in cards) cnt[cards[c].grade] = (cnt[cards[c].grade] || 0) + 1;
  log(`saved ${f}: ` + Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${k} ${v}`).join(", "));
  process.exit(0);
}
