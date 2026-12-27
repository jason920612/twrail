"""Match adjacent scheduled stations to directed paths through OSM rail nodes.
Run after extract-rail.py. The generated database is licensed under ODbL.
"""

import gzip
import heapq
import json
import math
import re
import sys
from collections import defaultdict

from shapely import LineString, Point, STRtree, box

country, dataset = sys.argv[1:3]
jp = country == "japan"
with gzip.open("local/rail-source/" + country + ".json.gz") as f:
    ways, raw = json.load(f)
net = json.load(open("public/" + dataset + ".json", encoding="utf8"))
nodes = {int(i): v for i, v in raw.items()}
del raw
sx, sy = (91500 if jp else 101500), 111200


def project(p):
    return p[0] * sx, p[1] * sy


xy = {i: project(p) for i, p in nodes.items()}


def norm(s):
    return re.sub(r"[駅站 　]", "", s.replace("臺", "台").replace("高鐵", ""))


def number(s):
    m = re.fullmatch(r"第?([0-9]{1,2}[AB]?|[一二三四五六七八九])(?:月台|番線|番のりば)?", s or "")
    if not m:
        return ""
    n = m[1]
    return str("十一二三四五六七八九".index(n)) if n in "一二三四五六七八九" else n


rails, platforms, surfaces, segments = [], [], [], []
for wid, ns, t in ways:
    if len(ns) < 2 or not all(i in xy for i in ns):
        continue
    if t["railway"].startswith("platform"):
        surfaces.append(LineString([xy[i] for i in ns]))
        platforms.append((wid, ns, t))
    elif t.get("usage") not in ("industrial", "military", "tourism") and t.get("access") != "private":
        segments.append(LineString([xy[i] for i in ns]))
        rails.append((wid, ns, t))
del ways
ptree, rtree = STRtree(surfaces), STRtree(segments)
# Split only within a single way when the mapper supplied a platform but
# no stopping point. Never join neighbouring ways by coordinate proximity.
split = defaultdict(dict)
by_stop = defaultdict(dict)
platform_rings = {}
labels = {}
through = set()


def stop(i):
    t = nodes[i][2] or {}
    return t.get("railway") == "stop" or t.get("public_transport") == "stop_position"


for sid, st in net["stops"].items():
    if (st["p"][0] > 125) != jp:
        continue
    x, y = project(st["p"])
    pin = Point(x, y)
    pname = norm(st["name"])
    near = box(x - 260, y - 260, x + 260, y + 260)
    plats = sorted(ptree.query(near))
    for j in plats:
        wid, ns, _ = platforms[j]
        if ns[0] == ns[-1] and len(ns) > 3:
            platform_rings[wid] = [nodes[i][:2] for i in ns[:-1]]
    candidates = []
    for j in sorted(rtree.query(near)):
        wid, ns, t = rails[j]
        gauge = t.get("gauge", "")
        if not jp:
            if st.get("metro") and t["railway"] not in ("subway", "light_rail", "monorail"):
                continue
            if not st.get("metro") and (
                t["railway"] != "rail" or (gauge and ("1435" if st.get("hsr") else "1067") not in gauge)
            ):
                continue
        elif sid.startswith("JT") and t["railway"] not in (
            "subway",
            "rail",
            "monorail",
            "tram",
            "light_rail",
        ):
            continue
        elif not sid.startswith(("JT", "JN")) and (
            t["railway"] != "rail" or gauge and "1067" not in gauge
        ):
            continue
        rail = segments[j]
        if rail.distance(pin) > 215:
            continue
        stops = [i for i in ns if stop(i) and math.dist((x, y), xy[i]) < 250]
        if stops:
            i = min(stops, key=lambda i: math.dist((x, y), xy[i]))
            a = nodes[i][2]
            if a.get("name") and norm(a["name"]) != pname and math.dist((x, y), xy[i]) > 85:
                continue
            point = Point(xy[i])
        else:
            if t.get("service") in ("crossover", "siding") or rail.distance(pin) > 105:
                continue
            pos = rail.project(pin)
            if min(pos, rail.length - pos) < 1:
                continue
            point = rail.interpolate(pos)
            a = {}
        close = sorted((surfaces[k].distance(point), k) for k in plats)
        k = close[0][1] if close and 0.6 < close[0][0] < 3.4 else None
        if not stops:
            if k is None and (rail.distance(pin) > 36 or t.get("service") or t["railway"] != "rail"):
                continue
            i = -len(nodes) - 1
            xy[i] = (point.x, point.y)
            nodes[i] = [round(point.x / sx, 7), round(point.y / sy, 7), None]
            split[j][pos] = i
            if k is None:
                through.add(i)
        label = (
            number(t.get("railway:track_ref"))
            or number(a.get("railway:track_ref"))
            or number(a.get("local_ref") if not st.get("hsr") else "")
            or number(a.get("ref"))
        )
        if k is not None and not label:
            tag = platforms[k][2]
            label = number(tag.get("ref")) or number(tag.get("name"))
        if label:
            labels[i] = label
        score = point.distance(pin) + (0 if stops else 65)
        candidates.append((score, i))
    for score, i in sorted(set(candidates)):
        if len(by_stop[sid]) >= 12:
            break
        by_stop[sid].setdefault(i, score)

adj = defaultdict(list)
for j, (_, ns, t) in enumerate(rails):
    if j in split:
        points = [(0, ns[0])]
        for i, v in zip(ns, ns[1:]):
            points.append((points[-1][0] + math.dist(xy[i], xy[v]), v))
        ns = [i for _, i in sorted(points + list(split[j].items()))]
    for u, v in zip(ns, ns[1:]):
        d = math.dist(xy[u], xy[v])
        if d < 0.01:
            continue
        adj[u].append((v, d, j, 1))
        adj[v].append((u, d, j, -1))


def turn(u, v, w):
    a, b, c = xy[u], xy[v], xy[w]
    return ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (
        math.dist(a, b) * math.dist(b, c)
    )


out = {"nodes": [], "edges": {}, "platforms": list(platform_rings.values())}
indices = {}


def index(i):
    if i not in indices:
        x, y, t = nodes[i]
        p = [x, y]
        switch = (t or {}).get("railway") == "switch"
        if switch or i in labels or i in through:
            p.append(2 if i in through else int(switch))
        if i in labels:
            p.append(labels[i])
        indices[i] = len(out["nodes"])
        out["nodes"].append(p)
    return indices[i]


def direction(i, v, s, sign):
    # Prefer the left track of an otherwise equivalent double track.
    x, y = xy[i]
    dx, dy = xy[v][0] - x, xy[v][1] - y
    l = math.hypot(dx, dy)
    for other in by_stop[s]:
        a, b = xy[other][0] - x, xy[other][1] - y
        if 2.7 < (dx * b - dy * a) * sign / l < 6.5 and abs(dx * a + dy * b) / l < 32:
            return 1
    return 0


def routes(start, targets, guide, a, b):
    # Include the incoming node in Dijkstra state. A facing connection
    # cannot be traversed backwards into the other diverging track.
    todo = [(0, 0, start, 0)]
    prev = {}
    seen = set()
    best = {(0, start): 0}
    limit = guide.length * 1.32 + 180
    while todo and len(seen) < len(targets):
        cost, u, v, d = heapq.heappop(todo)
        if best.get((u, v)) != cost:
            continue
        if v in targets and v != start and v not in seen:
            seen.add(v)
            ns, js = [v], []
            p, q = u, v
            while p:
                ns.append(p)
                h, j, sign = prev[p, q]
                js.append((j, sign))
                p, q = h, p
            ns.reverse()
            if d < guide.length * 0.67 or d > limit:
                continue
            gauges = set()
            elec = 0
            bias = 0
            for j, sign in js:
                t = rails[j][2]
                g = t.get("gauge")
                if g and g.isdigit():
                    gauges.add(int(g))
                if t.get("electrified") == "contact_line":
                    elec += 1
                flag = t.get("railway:preferred_direction")
                if flag in ("forward", "backward"):
                    bias += sign * (1 if flag == "forward" else -1)
            if len(gauges) > 1:
                continue
            # Reject accidental links to parallel lines and distant detours.
            if any(guide.distance(Point(xy[i])) > 180 for i in ns[:: max(1, len(ns) // 24)]):
                continue
            weight = round(
                cost - d + abs(d - guide.length) * 0.12 + 0.06 * (by_stop[a][start] + targets[v])
            )

            def score(s):
                return (
                    weight
                    + 30 * (direction(start, ns[1], a, s) + direction(v, ns[-2], b, -s))
                    + (180 if bias * s < 0 else 0)
                )

            # Compare with the straightest traversable connection on each side.
            # A turnout marker alone does not imply diverging movement.
            branches = []
            for left, node, right in zip(ns, ns[1:], ns[2:]):
                if (nodes[node][2] or {}).get("railway") != "switch":
                    continue
                straight = max(
                    max(turn(left, node, z), turn(right, node, z)) for z, _, _, _ in adj[node]
                )
                if straight - turn(left, node, right) > 0.00015:
                    branches.append(index(node))
            yield [
                [index(i) for i in ns],
                score(1),
                score(-1),
                next(iter(gauges), 1067),
                int(elec * 2 >= len(js)),
                branches,
            ]
            continue
        for w, l, j, sign in adj[v]:
            if w == u or d + l > limit or (u and turn(u, v, w) < 0.5):
                continue
            t = rails[j][2]
            extra = 0
            if t.get("service") == "crossover":
                extra += l * 0.45
            if t.get("service") == "siding":
                extra += l * 0.08
            if u and len(adj[v]) > 2:
                if (nodes[v][2] or {}).get("railway") in ("railway_crossing", "crossing") and prev[u, v][
                    1
                ] != j:
                    continue
                extra += min(36, (1 - turn(u, v, w)) * 2200)
            val = cost + l + extra
            if val >= best.get((v, w), math.inf):
                continue
            best[v, w] = val
            prev[v, w] = u, j, sign
            heapq.heappush(todo, (val, v, w, d + l))


for key, line in net["edges"].items():
    a, b = key.split("-")[:2]
    if not by_stop[a] or not by_stop[b]:
        continue
    guide = LineString([project(p) for p in line])
    paths = [item for start in by_stop[a] for item in routes(start, by_stop[b], guide, a, b)]
    if paths:
        out["edges"][key] = paths
file = "public/tracks-" + ("atlas" if dataset == "japan" else country) + ".json"
with open(file, "w") as f:
    json.dump(out, f, separators=(",", ":"))
print(
    file,
    len(out["edges"]),
    len(indices),
    len(platform_rings),
    sum(1 for p in out["nodes"] if len(p) > 2 and p[2] == 1),
)
