"""CI verifier for Builds submissions. Reads the issue body from ISSUE_BODY, validates the team
(well-formed, crate-legal, not a duplicate, correct supporter count for its category), computes
its metric, and on success appends it to ../builds.json. Story builds are scored by mean win rate
across every EXTREME chapter of both seasons, each season at its story level cap (Season 1: 15,
Season 2: 20); eff_s1 / eff_s2 keep the per-season means. PvP builds cross-validate: a round-robin among ALL PvP builds is
re-run on every accept, so every PvP build's standing adjusts as the pool grows. Always writes
result.md (the comment) and sets GITHUB_OUTPUT status."""
import sim, json, os, re, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PVP_OK = set(json.load(open(os.path.join(HERE, "pvp_ok_ids.json"))))       # usable cards, story skins allowed
STORY_OK = set(json.load(open(os.path.join(HERE, "story_ok_ids.json"))))   # excludes story-locked skins
DECKS = json.load(open(os.path.join(HERE, "enemy_decks.json")))
BUILDS_PATH = os.path.join(ROOT, "builds.json")
BUILDS = json.load(open(BUILDS_PATH)) if os.path.exists(BUILDS_PATH) else []

def sig(leaders, supp):
    return ",".join(map(str, sorted(leaders))) + "|" + ",".join(map(str, sorted(supp)))

CAP = {1: 15, 2: 20}   # story level cap per season = the level every card is rated at
def season_of(ch): return 2 if ch.startswith("S2") else 1

# Battles run on the site's own engine (lab_engine.js) through battles.js under Node, the same engine the
# site's simulator uses; the old Python engine was retired on Oct 5 2026.
import subprocess
_NODE = {"p": None, "sent": set()}
def battles(ek, ed, n, story=True, pd=None, trio=None, lv=20, supp=()):
    """n battles (seed 13*k+5) of the player deck (pd, or trio at level lv + supp) vs enemy deck ed -> {w,l,d}"""
    if _NODE["p"] is None:
        _NODE["p"] = subprocess.Popen(["node", os.path.join(HERE, "battles.js")], cwd=HERE, stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, text=True, bufsize=1, encoding="utf-8")
    job = {"ek": ek, "n": n, "sa": 13, "sb": 5, "story": story}
    if pd is not None: job["pd"] = pd
    else: job.update(trio=list(trio), lv=lv, supp=list(supp))
    if ek not in _NODE["sent"]: job["ed"] = ed; _NODE["sent"].add(ek)
    _NODE["p"].stdin.write(json.dumps(job) + chr(10)); _NODE["p"].stdin.flush()
    return json.loads(_NODE["p"].stdout.readline())

def story_eff(leaders, supp, n=250):
    """-> (overall, season1, season2) mean EXTREME win rates, [s1 fights won 95%+, s1 fights, s2 won, s2 fights]
    (the 95%+ count is the site's headline score, the same one the Best teams overall list is sorted by)."""
    per = {1: [], 2: []}
    for ch, ed in DECKS.items():
        r = battles(ch, ed, n, trio=leaders, lv=CAP[season_of(ch)], supp=supp)
        per[season_of(ch)].append(r["w"] / n)
    allv = per[1] + per[2]
    m = lambda x: sum(x) / len(x) if x else None
    cl = [sum(x >= 0.95 for x in per[1]), len(per[1]), sum(x >= 0.95 for x in per[2]), len(per[2])]
    return m(allv), m(per[1]), m(per[2]), cl

def pvp_league(builds, n=120):
    """Round-robin among all PvP builds; sets each build's 'pvp' (win fraction) and 'rec' [W,L,D].
    timeout = draw. Each unordered pair plays once and is credited to both sides."""
    k = len(builds)
    if k < 2:
        for b in builds:
            b["pvp"], b["rec"] = None, [0, 0, 0]
        return
    # online fights use real levels up to 20 since v189 (the old level-10 cap is gone): every build plays at 20
    decks = [[sim.apply_player_level(sim.LEADERS[i], 20) for i in b["leaders"]] + [dict(sim.LEADERS[i]) for i in b.get("supp", [])]
             for b in builds]
    W = [0]*k; L = [0]*k; D = [0]*k; N = [0]*k
    for i in range(k):
        for j in range(i + 1, k):
            r = battles(f"pvp{j}", decks[j], n, story=False, pd=decks[i])   # PvP: story_mode off, timeout = draw
            W[i] += r["w"]; L[j] += r["w"]; L[i] += r["l"]; W[j] += r["l"]; D[i] += r["d"]; D[j] += r["d"]
            N[i] += n; N[j] += n
    for idx, b in enumerate(builds):
        b["pvp"] = round(W[idx] / N[idx], 3) if N[idx] else None
        b["rec"] = [W[idx], L[idx], D[idx]]

def finish(status, comment):
    open(os.path.join(HERE, "result.md"), "w", encoding="utf-8").write(comment)
    gh_out = os.environ.get("GITHUB_OUTPUT")
    if gh_out:
        with open(gh_out, "a") as f:
            f.write(f"status={status}\n")
    print(f"[{status}] {comment}")
    raise SystemExit(0)

class Reject(Exception):
    pass

def main():
    body = os.environ.get("ISSUE_BODY", "")
    m = re.search(r"```json\s*(\{.*?\})\s*```", body, re.S)
    if not m:
        raise Reject("I couldn't find a team block in this issue. Please submit through the Sandbox's **Submit current team** button so the format is correct.")
    try:
        data = json.loads(m.group(1))
    except Exception:
        raise Reject("the team block wasn't valid JSON.")
    leaders = data.get("leaders") or []
    supp = data.get("supp") or []
    by = str(data.get("by") or "").strip()
    cat = str(data.get("for") or "story").lower()

    if cat not in ("story", "pvp", "both"):
        raise Reject("category must be **story**, **pvp**, or **both**.")
    if not isinstance(leaders, list) or len(leaders) != 3:
        raise Reject("a build needs exactly **3 leaders**.")
    if not isinstance(supp, list) or len(supp) > 4:
        raise Reject("supporters must be **0 to 4** cards.")
    try:
        leaders = [int(x) for x in leaders]; supp = [int(x) for x in supp]
    except Exception:
        raise Reject("card ids must be numbers.")
    if len(set(leaders)) != 3:
        raise Reject("the 3 leaders must be different cards.")
    if set(leaders) & set(supp):
        raise Reject("a card can't be both a leader and a supporter.")
    if len(set(supp)) != len(supp):
        raise Reject("supporters must be different cards.")
    if cat in ("pvp", "both") and len(supp) != 4:
        raise Reject("**PvP builds need exactly 4 supporters** (the ranked-PvP rule).")
    if not re.match(r"^[A-Za-z0-9_. -]{2,24}$", by):
        raise Reject("username must be 2-24 letters, numbers, or _ . -")
    allowed = STORY_OK if cat in ("story", "both") else PVP_OK
    for i in leaders + supp:
        if i not in sim.LEADERS:
            raise Reject(f"card #{i} doesn't exist.")
        if i not in allowed:
            if i in PVP_OK:
                raise Reject(f"**{sim.LEADERS[i]['name']}** is a story-reward skin, which can't go in a Story build (it's locked behind story progress). It's fine in PvP builds.")
            raise Reject(f"**{sim.LEADERS[i]['name']}** can't be used in builds.")

    s = sig(leaders, supp)
    for b in BUILDS:
        if sig(b["leaders"], b.get("supp", [])) == s:
            raise Reject(f"that exact team is already on the board, discovered by **{b['by']}**. First to discover keeps it.")

    entry = {"leaders": leaders, "supp": supp, "by": by,
             "date": datetime.date.today().isoformat(), "for": cat}
    if cat in ("story", "both"):
        e, e1, e2, cl = story_eff(leaders, supp)
        entry["eff"], entry["eff_s1"], entry["eff_s2"], entry["cl"] = round(e, 3), round(e1, 3), round(e2, 3), cl
    BUILDS.append(entry)
    if cat in ("pvp", "both"):
        pvp_builds = [b for b in BUILDS if b.get("for") in ("pvp", "both")]
        pvp_league(pvp_builds)   # mutates entries in-place (they are refs into BUILDS)

    json.dump(BUILDS, open(BUILDS_PATH, "w"), indent=1)

    names = " + ".join(sim.LEADERS[i]["name"].replace("Linguine", "L.") for i in leaders)
    bits = []
    if entry.get("eff") is not None:
        bits.append(f"**{entry['eff']*100:.0f}%** story efficiency (Season 1 {entry['eff_s1']*100:.0f}%, Season 2 {entry['eff_s2']*100:.0f}%)")
    if entry.get("pvp") is not None:
        rec = entry.get("rec", [0,0,0])
        bits.append(f"**{entry['pvp']*100:.0f}%** PvP win rate ({rec[0]}-{rec[1]}-{rec[2]}) against the current build pool")
    metric = " and ".join(bits) if bits else "added"
    extra = ""
    if cat in ("pvp", "both"):
        extra = "\n\nAll PvP standings were re-run to include this team."
    finish("accepted",
           f"Verified and added to the Builds board.\n\n**{names}** by **{by}** ({cat}) - {metric}.{extra}")

if __name__ == "__main__":
    try:
        main()
    except Reject as r:
        finish("rejected", f"Sorry, this submission wasn't added: {r}")
    except SystemExit:
        raise
    except Exception as ex:
        finish("error", f"The verifier hit an unexpected error: `{ex}`. Ping the maintainer.")
