#!/usr/bin/env python3
"""CeedMart Google Ads — campaigns as code.

  python3 ads.py check    validate campaigns.toml (limits, landing pages,
                          duplicates, keywords blocked by negatives, budget)
  python3 ads.py export   write Google Ads Editor CSVs to ./export/
  python3 ads.py push     create everything PAUSED via the Google Ads API
  python3 ads.py report   last 7 days: spend, clicks, conversions, CPA

check and export need only the standard library. push and report need the
google-ads package and credentials (see README.md); until the developer
token is approved, import the CSVs with Google Ads Editor instead.
"""

from __future__ import annotations

import csv
import re
import sys
import tomllib
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPEC = HERE / "campaigns.toml"
DAYS_PER_MONTH = 30.4

# Google Ads limits (characters). ₦ counts as one.
L = {
    "headline": 30, "description": 90, "long_headline": 90,
    "sitelink_text": 25, "sitelink_desc": 35, "callout": 25,
    "keyword_chars": 80, "keyword_words": 10,
}


def load() -> dict:
    with SPEC.open("rb") as f:
        return tomllib.load(f)


def rsa_parts(campaign: dict, group: dict) -> tuple[list[str], list[str]]:
    """An ad group's responsive search ad: its own headlines first."""
    heads, seen = [], set()
    for h in [*group.get("headlines", []), *campaign.get("headlines", [])]:
        if h.lower() not in seen:
            seen.add(h.lower())
            heads.append(h)
    return heads[:15], campaign.get("descriptions", [])[:4]


def blocked_by(keyword: str, negatives: list[str]) -> str | None:
    words = f" {keyword.lower()} "
    for n in negatives:
        if f" {n.lower()} " in words:
            return n
    return None


def url_ok(url: str) -> tuple[str, int | str]:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (ceedmart-ads-check)"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read(1_000_000).decode("utf-8", "ignore")
            # The storefront answers 200 even for its not-found page. Look
            # only at rendered HTML: Next.js also ships the not-found
            # template inside <script> payloads on every page.
            visible = re.sub(r"<script\b.*?</script>", "", body, flags=re.S | re.I).lower()
            if "could not be found" in visible or "page not found" in visible:
                return url, "not-found page"
            return url, r.status
    except Exception as e:  # noqa: BLE001 — report, don't crash
        return url, getattr(e, "code", str(e))


def check(spec: dict) -> int:
    errors: list[str] = []
    warns: list[str] = []
    site = spec["account"]["site"].rstrip("/")
    shared = spec.get("shared_negatives", {}).get("general", [])
    urls: set[str] = set()

    def lim(kind: str, text: str, where: str):
        if len(text) > L[kind]:
            errors.append(f"{where}: {kind} too long ({len(text)}>{L[kind]}): {text!r}")

    total_daily = 0
    for c in spec.get("campaign", []):
        cn = c["name"]
        total_daily += c.get("daily_budget", 0)
        negs = [*shared, *c.get("negatives", [])]
        for h in c.get("headlines", []):
            lim("headline", h, cn)
        for d in c.get("descriptions", []):
            lim("description", d, cn)
        for h in c.get("long_headlines", []):
            lim("long_headline", h, cn)

        if c["type"] == "performance_max":
            if not 3 <= len(c.get("headlines", [])) <= 15:
                errors.append(f"{cn}: PMax needs 3–15 headlines")
            if not 1 <= len(c.get("long_headlines", [])) <= 5:
                errors.append(f"{cn}: PMax needs 1–5 long headlines")
            if not 2 <= len(c.get("descriptions", [])) <= 5:
                errors.append(f"{cn}: PMax needs 2–5 descriptions")
            continue

        seen_kw: dict[str, str] = {}
        for g in c.get("ad_group", []):
            gn = f"{cn} › {g['name']}"
            for h in g.get("headlines", []):
                lim("headline", h, gn)
            heads, descs = rsa_parts(c, g)
            if len(heads) < 3:
                errors.append(f"{gn}: RSA needs ≥3 headlines (has {len(heads)})")
            if len(descs) < 2:
                errors.append(f"{gn}: RSA needs ≥2 descriptions")
            if len([*g.get("headlines", []), *c.get("headlines", [])]) > 15:
                warns.append(f"{gn}: more than 15 headlines — the last campaign headlines are dropped")
            urls.add(site + g["final_url"])
            for match in ("phrase", "exact"):
                for k in g.get(match, []):
                    w = f"{gn} [{match}] {k!r}"
                    if k != k.lower():
                        errors.append(f"{w}: keywords are written lower-case")
                    if len(k) > L["keyword_chars"] or len(k.split()) > L["keyword_words"]:
                        errors.append(f"{w}: keyword too long")
                    if (n := blocked_by(k, negs)):
                        errors.append(f"{w}: blocked by negative {n!r}")
                    key = f"{match}:{k}"
                    if key in seen_kw:
                        warns.append(f"{w}: also in ad group {seen_kw[key]!r} (they compete)")
                    seen_kw[key] = g["name"]

    for s in spec.get("sitelink", []):
        lim("sitelink_text", s["text"], "sitelink")
        lim("sitelink_desc", s["desc1"], f"sitelink {s['text']}")
        lim("sitelink_desc", s["desc2"], f"sitelink {s['text']}")
        urls.add(site + s["final_url"])
    for t in spec.get("callouts", {}).get("items", []):
        lim("callout", t, "callout")

    monthly = round(total_daily * DAYS_PER_MONTH)
    cap = spec["account"].get("monthly_cap")
    print(f"Budget: ₦{total_daily:,}/day ≈ ₦{monthly:,}/month (all campaigns on)")
    if cap and monthly > cap:
        errors.append(f"budget ₦{monthly:,}/month exceeds monthly_cap ₦{cap:,}")

    print(f"Checking {len(urls)} landing pages…")
    with ThreadPoolExecutor(8) as ex:
        for url, status in ex.map(url_ok, sorted(urls)):
            mark = "ok " if status == 200 else "BAD"
            print(f"  {mark} {status}  {url}")
            if status != 200:
                errors.append(f"landing page {url}: {status}")

    for w in warns:
        print(f"warn: {w}")
    for e in errors:
        print(f"ERROR: {e}")
    n_kw = sum(len(g.get("phrase", [])) + len(g.get("exact", []))
               for c in spec.get("campaign", []) for g in c.get("ad_group", []))
    print(f"\n{len(spec.get('campaign', []))} campaigns, "
          f"{sum(len(c.get('ad_group', [])) for c in spec.get('campaign', []))} ad groups, "
          f"{n_kw} keywords — {'OK' if not errors else f'{len(errors)} error(s)'}")
    return 1 if errors else 0


def export(spec: dict) -> int:
    """CSV files Google Ads Editor imports (Account → Import → From file)."""
    out = HERE / "export"
    out.mkdir(exist_ok=True)
    site = spec["account"]["site"].rstrip("/")
    shared = spec.get("shared_negatives", {}).get("general", [])
    search = [c for c in spec.get("campaign", []) if c["type"] == "search"]

    with (out / "1-campaigns.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Campaign", "Campaign Type", "Networks", "Budget", "Budget type",
                    "Bid Strategy Type", "Languages", "Campaign Status", "Ad Schedule"])
        for c in search:
            sched = ""
            if c.get("schedule"):
                a, b = c["schedule"].split("-")
                sched = ";".join(f"({d}[{a}-{b}])" for d in
                                 ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"])
            w.writerow([c["name"], "Search", "Google search", c["daily_budget"], "Daily",
                        "Maximize clicks" if c["bidding"] == "maximize_clicks" else "Maximize conversions",
                        "en", "Paused", sched])

    with (out / "2-locations.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Campaign", "Location"])
        for c in search:
            for loc in c["locations"]:
                w.writerow([c["name"], loc])

    with (out / "3-ad-groups.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Campaign", "Ad Group", "Max CPC", "Ad Group Status"])
        for c in search:
            for g in c["ad_group"]:
                w.writerow([c["name"], g["name"], c.get("max_cpc", ""), "Enabled"])

    with (out / "4-keywords.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Campaign", "Ad Group", "Keyword", "Criterion Type", "Status"])
        for c in search:
            for g in c["ad_group"]:
                for k in g.get("phrase", []):
                    w.writerow([c["name"], g["name"], k, "Phrase", "Enabled"])
                for k in g.get("exact", []):
                    w.writerow([c["name"], g["name"], k, "Exact", "Enabled"])

    with (out / "5-negative-keywords.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Campaign", "Keyword", "Criterion Type"])
        for c in search:
            for k in [*shared, *c.get("negatives", [])]:
                w.writerow([c["name"], k, "Campaign Negative Phrase"])

    with (out / "6-responsive-search-ads.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Campaign", "Ad Group", "Ad type", "Final URL", "Final URL suffix",
                    *[f"Headline {i}" for i in range(1, 16)],
                    *[f"Description {i}" for i in range(1, 5)], "Status"])
        suffix = spec["account"].get("final_url_suffix", "")
        for c in search:
            slug = re.sub(r"[^a-z0-9]+", "-", c["name"].lower()).strip("-")
            for g in c["ad_group"]:
                heads, descs = rsa_parts(c, g)
                w.writerow([c["name"], g["name"], "Responsive search ad", site + g["final_url"],
                            suffix.replace("{_campaign}", slug),
                            *heads, *[""] * (15 - len(heads)),
                            *descs, *[""] * (4 - len(descs)), "Enabled"])

    with (out / "7-sitelinks-callouts.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Campaign", "Asset type", "Link Text", "Description Line 1",
                    "Description Line 2", "Final URL", "Callout text"])
        for c in search:
            for s in spec.get("sitelink", []):
                w.writerow([c["name"], "Sitelink", s["text"], s["desc1"], s["desc2"],
                            site + s["final_url"], ""])
            for t in spec.get("callouts", {}).get("items", []):
                w.writerow([c["name"], "Callout", "", "", "", "", t])

    print(f"Wrote {len(list(out.glob('*.csv')))} files to {out}")
    print("Performance Max is not in the CSVs: it is created once the feed and "
          "conversion data exist (push, or the Ads UI).")
    return 0


def needs_api(cmd: str) -> int:
    print(f"`{cmd}` needs the Google Ads API: the google-ads package, a developer "
          "token (manager account → API Center) and an OAuth client. See README.md.")
    return 2


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "check"
    spec = load()
    if cmd == "check":
        return check(spec)
    if cmd == "export":
        return check(spec) or export(spec)
    if cmd in ("push", "report"):
        return needs_api(cmd)
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
