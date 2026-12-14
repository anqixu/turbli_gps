"""Builds static/data/countries.geojson from Natural Earth 1:50m data.

Every country's outline, labelled by ISO code, plus the provinces and states
of the US, Canada and China, which are labelled by postal code (Chinese
provinces by their name in Chinese, without 省, 市 or 自治区) in place of the country.
"""
import json
import sys

admin0_path, admin1_path, out_path = sys.argv[1:4]
SPLIT = {"USA", "CAN", "CHN"}
# Chinese province names without their 省, 市 or 自治区 suffix: name_zh starts with one.
CHINA_NAMES = [
    "北京", "天津", "河北", "山西", "内蒙古", "辽宁", "吉林",
    "黑龙江", "上海", "江苏", "浙江", "安徽", "福建", "江西",
    "山东", "河南", "湖北", "湖南", "广东", "广西", "海南",
    "重庆", "四川", "贵州", "云南", "西藏", "陕西", "甘肃",
    "青海", "宁夏", "新疆",
]
TOLERANCE = 0.03  # degrees, about 3 km


def simplify(points, tolerance):
    """Douglas-Peucker on [lon, lat] points."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        (x0, y0), (x1, y1) = points[a], points[b]
        dx, dy = x1 - x0, y1 - y0
        norm = (dx * dx + dy * dy) ** 0.5
        worst, index = 0.0, -1
        for i in range(a + 1, b):
            x, y = points[i]
            d = abs(dy * (x - x0) - dx * (y - y0)) / norm if norm else ((x - x0) ** 2 + (y - y0) ** 2) ** 0.5
            if d > worst:
                worst, index = d, i
        if worst > tolerance:
            keep[index] = True
            stack += [(a, index), (index, b)]
    return [p for p, k in zip(points, keep) if k]


def ring(points):
    out = [[round(x, 3), round(y, 3)] for x, y in simplify(points, TOLERANCE)]
    return out if len(out) >= 4 else None


def geometry(g):
    polygons = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
    result = []
    for polygon in polygons:
        rings = [ring(r) for r in polygon]
        if rings[0]:
            result.append([r for r in rings if r])
    return {"type": "MultiPolygon", "coordinates": result} if result else None


def feature(g, **properties):
    shape = geometry(g)
    return shape and {"type": "Feature", "properties": properties, "geometry": shape}


features = []
for f in json.load(open(admin0_path))["features"]:
    p = f["properties"]
    code = p["ISO_A2_EH"] if p["ISO_A2_EH"] != "-99" else ""
    # The split countries keep their outline for the national border, unlabelled.
    split = p["ADM0_A3"] in SPLIT
    features.append(feature(f["geometry"], kind="country", name=p["NAME"], code="" if split else code,
                            lx=round(p["LABEL_X"], 3), ly=round(p["LABEL_Y"], 3)))
for f in json.load(open(admin1_path))["features"]:
    p = f["properties"]
    if p["adm0_a3"] not in SPLIT:
        continue
    code = p["postal"]
    if p["adm0_a3"] == "CHN":
        code = next(name for name in CHINA_NAMES if p["name_zh"].startswith(name))
    lx = p.get("label_x") or p.get("longitude")
    ly = p.get("label_y") or p.get("latitude")
    features.append(feature(f["geometry"], kind="province", country=p["adm0_a3"], name=p["name"], code=code,
                            lx=round(lx, 3), ly=round(ly, 3)))
features = [f for f in features if f]
with open(out_path, "w", encoding="utf-8") as out:
    json.dump({"type": "FeatureCollection", "features": features}, out, ensure_ascii=False, separators=(",", ":"))
print(len(features), "features")
