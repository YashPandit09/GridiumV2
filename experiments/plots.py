"""Draw Phase 14 charts as SVG from summary.json. No measured value is typed here."""
import json
import math
from html import escape

from run import OUT, POLICIES, SCENARIOS

SURFACE, INK, MUTED, GRID = "#191919", "#f2f2f2", "#a8a8a8", "#383838"
# Validated default dark palette, slots 1-3. Color follows the policy in every chart.
COLORS = dict(zip(POLICIES, ("#338ced", "#e76624", "#00a888")))
NAMES = dict(zip(POLICIES, ("Fixed 134 bps", "Rule", "DDPG")))
W, H, LEFT, RIGHT, TOP, BOTTOM = 760, 340, 76, 20, 62, 46


def text(x, y, value, fill=MUTED, anchor="start", size=12):
    return (f'<text x="{x:.1f}" y="{y:.1f}" fill="{fill}" font-size="{size}" '
            f'text-anchor="{anchor}">{escape(str(value))}</text>')


def frame(title, subtitle, low, high, xlabel, body, legend=()):
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" role="img" '
             f'font-family="system-ui, sans-serif"><title>{escape(title)}</title>',
             f'<rect width="{W}" height="{H}" fill="{SURFACE}"/>',
             text(16, 22, title, INK, size=15), text(16, 40, subtitle)]
    # Enough decimals that neighbouring ticks never print the same label.
    places = max(0, math.ceil(-math.log10((high - low) / 4)) + 1)
    for i in range(5):
        value = low + (high - low) * i / 4
        y = scale(value, low, high)
        parts.append(f'<line x1="{LEFT}" x2="{W - RIGHT}" y1="{y:.1f}" y2="{y:.1f}" stroke="{GRID}"/>')
        parts.append(text(LEFT - 8, y + 4, f"{value:.{places}f}", anchor="end"))
    x = LEFT
    for name, color in legend:
        parts.append(f'<rect x="{x}" y="48" width="10" height="10" rx="2" fill="{color}"/>')
        parts.append(text(x + 15, 57, name, INK))
        x += 30 + 7 * len(name)
    parts += body
    parts.append(text((LEFT + W - RIGHT) / 2, H - 10, xlabel, anchor="middle"))
    return "".join(parts) + "</svg>\n"


def scale(value, low, high):
    return H - BOTTOM - (value - low) / (high - low) * (H - BOTTOM - TOP)


def bounds(values):
    low, high = min(values), max(values)
    pad = (high - low) * 0.08 or abs(high) * 0.05 or 1
    return (max(0, low - pad) if low >= 0 else low - pad), high + pad


def lines(title, subtitle, xlabel, xs, series):
    """series: list of (name, color, values, dashed)."""
    low, high = bounds([v for _, _, values, _ in series for v in values])
    span = max(xs) - min(xs) or 1
    def px(x):
        return LEFT + (x - min(xs)) / span * (W - LEFT - RIGHT)
    body = [text(px(x), H - BOTTOM + 16, x, anchor="middle") for x in xs[::max(1, len(xs) // 8)]]
    for name, color, values, dashed in series:
        points = " ".join(f"{px(x):.1f},{scale(v, low, high):.1f}" for x, v in zip(xs, values))
        dash = ' stroke-dasharray="7 5"' if dashed else ""
        body.append(f'<polyline points="{points}" fill="none" stroke="{color}" stroke-width="2"{dash}/>')
        body += [f'<circle cx="{px(x):.1f}" cy="{scale(v, low, high):.1f}" r="4" fill="{color}" opacity="0">'
                 f'<title>{escape(name)} · {x}: {v:.6g}</title></circle>' for x, v in zip(xs, values)]
    legend = [(name, color) for name, color, _, _ in series] if len(series) > 1 else ()
    return frame(title, subtitle, low, high, xlabel, body, legend)


def differences(summary):
    """Mean paired difference and interval, per environment and candidate."""
    points = []
    for scenario in SCENARIOS:
        samples = summary["controllers"][scenario]["samples"]
        label = "extended" if "extended" in samples else "initial"
        for candidate, d in samples[label]["unmetDifference"].items():
            if d["n"]:
                points.append((scenario, candidate, d))
    low, high = bounds([0] + [v for *_, d in points for v in d["ci95"]])
    step = (W - LEFT - RIGHT) / max(len(points), 1)
    zero = scale(0, low, high)
    body = [f'<line x1="{LEFT}" x2="{W - RIGHT}" y1="{zero:.1f}" y2="{zero:.1f}" stroke="{MUTED}" stroke-width="2"/>']
    for i, (scenario, candidate, d) in enumerate(points):
        x = LEFT + step * (i + 0.5)
        top, bottom = scale(d["ci95"][1], low, high), scale(d["ci95"][0], low, high)
        tip = f'{scenario} {NAMES[candidate]}: {d["mean"]:.4f} kWh/day, n={d["n"]}'
        body.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{top:.1f}" y2="{bottom:.1f}" '
                    f'stroke="{COLORS[candidate]}" stroke-width="2"/>'
                    f'<circle cx="{x:.1f}" cy="{scale(d["mean"], low, high):.1f}" r="5" fill="{COLORS[candidate]}">'
                    f'<title>{escape(tip)}</title></circle>')
        body.append(text(x, H - BOTTOM + 16, scenario, anchor="middle", size=11))
    return frame("Unmet energy against the fixed fee", "kWh per day, candidate minus fixed; bars are 95% intervals",
                 low, high, "Environment (largest available sample)", body,
                 [(NAMES[c], COLORS[c]) for c in POLICIES[1:]])


def main():
    summary = json.loads((OUT / "summary.json").read_text(encoding="utf-8"))
    replay = summary["replay"]
    steps = replay["steps"]
    xs = [s["step"] for s in steps]
    seed = f'{replay["scenario"]} environment, seed {replay["seed"]}'

    def by_policy(key, convert=lambda v: v):
        return [(NAMES[p], COLORS[p], [convert(s["policies"][p][key]) for s in steps], False) for p in POLICIES]

    charts = {
        "unmet": differences(summary),
        "imbalance": lines("Gross imbalance", f"Absolute generation minus load in kW, {seed}", "Half-hour step", xs,
                           [("Imbalance", COLORS["fixed_134bps"],
                             [abs(s["generationKW"] - s["loadKW"]) for s in steps], False)]),
        "fee": lines("Fee response", f"Selected fee in basis points, {seed}", "Half-hour step", xs,
                     by_policy("feeBps")),
        "convergence": lines("Training reward", "Sandbox DDPG, total reward per episode (training seed 42)",
                             "Episode", [r["episode"] for r in summary["training"]],
                             [("DDPG", COLORS["ddpg"], [r["totalReward"] for r in summary["training"]], False)]),
        "reserve": lines("Reserve product", f"DDPG pool, Wh × minor units (×1e15), fees retained, {seed}",
                         "Half-hour step", xs,
                         [("Actual", COLORS["fixed_134bps"],
                           [int(s["policies"]["ddpg"]["actualK"]) / 1e15 for s in steps], False),
                          ("Expected from fills", COLORS["rule_based"],
                           [int(s["policies"]["ddpg"]["expectedK"]) / 1e15 for s in steps], True)]),
    }
    if summary["chain"]:
        runs = [r for r in summary["chain"]["repetitions"] if not r["failed"]]
        if runs:
            charts["proof"] = lines("Proof and receipt time", "Milliseconds, local host and in-process chain",
                                    "Repetition", [r["repetition"] for r in runs],
                                    [(label, color, [r[key] for r in runs], False) for label, key, color in
                                     zip(("Prove", "Verify", "Receipt"), ("proveMs", "verifyMs", "receiptMs"),
                                         COLORS.values())])
    folder = OUT / "plots"
    folder.mkdir(exist_ok=True)
    for name, svg in charts.items():
        (folder / f"{name}.svg").write_text(svg, encoding="utf-8")
    print(", ".join(charts))


if __name__ == "__main__":
    main()
