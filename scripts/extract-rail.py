import gzip
import json
import sys

import osmium as o

s = "local/rail-source/" + sys.argv[1]
ways = []
ids = set()
for w in o.FileProcessor(s + ".osm.pbf", o.osm.WAY).with_filter(
    o.filter.TagFilter(
        *[
            ("railway", x)
            for x in (
                "rail",
                "light_rail",
                "subway",
                "monorail",
                "narrow_gauge",
                "tram",
                "platform",
                "platform_edge",
                "funicular",
            )
        ]
    )
):
    t = dict(w.tags)
    if t.get("service") in ("yard", "spur"):
        continue
    ns = [n.ref for n in w.nodes]
    ids.update(ns)
    ways.append((w.id, ns, t))
print("ways", len(ways), len(ids), flush=True)
nodes = {}
for n in o.FileProcessor(s + ".osm.pbf", o.osm.NODE).with_filter(o.filter.IdFilter(list(ids))):
    nodes[n.id] = [round(n.location.lon, 7), round(n.location.lat, 7), dict(n.tags) if n.tags else None]
with gzip.open(s + ".json.gz", "wt", encoding="utf8", compresslevel=1) as f:
    json.dump([ways, nodes], f, ensure_ascii=False, separators=(",", ":"))
print("done", len(nodes))
