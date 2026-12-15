#!/usr/bin/env python3
"""CeedMart Search Console — read-only reports from the terminal.

  python3 gsc.py sites                 properties the reader can see
  python3 gsc.py report [days]         top searches and pages (default 28 days)
  python3 gsc.py queries [days] [n]    top n search queries
  python3 gsc.py pages [days] [n]      top n pages
  python3 gsc.py chances [days]        queries ranked 5–20 with impressions:
                                       the cheapest wins for content/SEO work
  python3 gsc.py sitemaps              submitted sitemaps and their status
  python3 gsc.py inspect <url>         Google's index status for one URL

Auth: no key file. gcloud (signed in as ceedrealty@gmail.com) impersonates
the service account search-console-reader@ceedmart.iam.gserviceaccount.com,
which has Restricted (read-only) access in Search Console. Standard library
only.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import subprocess
import sys
import urllib.parse
import urllib.request

SA = "search-console-reader@ceedmart.iam.gserviceaccount.com"
SCOPE = "https://www.googleapis.com/auth/webmasters.readonly"
# Domain property (verified by DNS TXT). Override with GSC_SITE if the
# property is a URL-prefix one, e.g. https://ceedmart.com/
SITE = os.environ.get("GSC_SITE", "sc-domain:ceedmart.com")
API = "https://www.googleapis.com/webmasters/v3"
INSPECT = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect"


def token() -> str:
    env = {**os.environ, "CLOUDSDK_CORE_ACCOUNT": "ceedrealty@gmail.com",
           "CLOUDSDK_CORE_PROJECT": "ceedmart"}
    out = subprocess.run(
        ["gcloud", "auth", "print-access-token",
         f"--impersonate-service-account={SA}", f"--scopes={SCOPE}"],
        capture_output=True, text=True, env=env)
    if out.returncode:
        sys.exit(f"gcloud could not get a token:\n{out.stderr.strip()}")
    return out.stdout.strip()


def call(url: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        url, data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token()}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        msg = e.read().decode()[:400]
        if e.code == 403:
            sys.exit(f"403 from Search Console. Has {SA} been added under "
                     f"Settings → Users and permissions for {SITE}?\n{msg}")
        sys.exit(f"HTTP {e.code}: {msg}")


def site_path() -> str:
    return f"{API}/sites/{urllib.parse.quote(SITE, safe='')}"


def search(days: int, dims: list[str], n: int = 25, filters: list | None = None) -> list[dict]:
    # Search Console data lags ~2–3 days.
    end = dt.date.today() - dt.timedelta(days=2)
    start = end - dt.timedelta(days=days - 1)
    body = {"startDate": str(start), "endDate": str(end), "dimensions": dims,
            "rowLimit": n, "dataState": "final"}
    if filters:
        body["dimensionFilterGroups"] = [{"filters": filters}]
    return call(f"{site_path()}/searchAnalytics/query", body).get("rows", [])


def table(rows: list[dict], label: str) -> None:
    if not rows:
        print("  (no data yet)")
        return
    print(f"  {'clicks':>6} {'impr':>7} {'ctr':>6} {'pos':>5}  {label}")
    for r in rows:
        key = r["keys"][0].replace("https://ceedmart.com", "")
        print(f"  {r['clicks']:>6.0f} {r['impressions']:>7.0f} {r['ctr']*100:>5.1f}% "
              f"{r['position']:>5.1f}  {key}")


def totals(days: int) -> None:
    rows = search(days, [], 1)
    if rows:
        r = rows[0]
        print(f"Last {days} days: {r['clicks']:.0f} clicks, {r['impressions']:.0f} impressions, "
              f"CTR {r['ctr']*100:.1f}%, avg position {r['position']:.1f}")


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "report"
    num = lambda i, d: int(argv[i]) if len(argv) > i else d  # noqa: E731
    if cmd == "sites":
        for s in call(f"{API}/sites").get("siteEntry", []) or [{"siteUrl": "(none — add the service account in Search Console)", "permissionLevel": ""}]:
            print(f"  {s['siteUrl']}  {s['permissionLevel']}")
    elif cmd == "report":
        d = num(2, 28)
        totals(d)
        print("\nTop searches:"); table(search(d, ["query"], 20), "query")
        print("\nTop pages:"); table(search(d, ["page"], 15), "page")
    elif cmd == "queries":
        table(search(num(2, 28), ["query"], num(3, 50)), "query")
    elif cmd == "pages":
        table(search(num(2, 28), ["page"], num(3, 50)), "page")
    elif cmd == "chances":
        rows = [r for r in search(num(2, 28), ["query"], 1000)
                if 5 <= r["position"] <= 20 and r["impressions"] >= 10]
        rows.sort(key=lambda r: -r["impressions"])
        print("Queries on page 1–2 that a better page could win:")
        table(rows[:40], "query")
    elif cmd == "sitemaps":
        for s in call(f"{site_path()}/sitemaps").get("sitemap", []) or []:
            sub = sum(int(c.get("submitted", 0)) for c in s.get("contents", []))
            print(f"  {s['path']}  last read {s.get('lastDownloaded', 'never')}  "
                  f"{sub} submitted  errors {s.get('errors', 0)} warnings {s.get('warnings', 0)}")
    elif cmd == "inspect" and len(argv) > 2:
        r = call(INSPECT, {"inspectionUrl": argv[2], "siteUrl": SITE})
        idx = r.get("inspectionResult", {}).get("indexStatusResult", {})
        for k in ("verdict", "coverageState", "robotsTxtState", "indexingState",
                  "pageFetchState", "lastCrawlTime", "googleCanonical", "userCanonical"):
            print(f"  {k:16} {idx.get(k, '')}")
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
