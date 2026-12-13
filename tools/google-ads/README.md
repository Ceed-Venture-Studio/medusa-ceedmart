# CeedMart Google Ads

Campaigns as code. `campaigns.toml` is the source of truth for what runs:
campaigns, ad groups, keywords, negatives, ad text, sitelinks, budgets.

```sh
python3 ads.py check    # character limits, landing pages, duplicates,
                        # keywords blocked by negatives, monthly budget cap
python3 ads.py export   # Google Ads Editor CSVs in ./export/
```

Both need only Python 3.11+ (standard library).

## Launching before API access

1. Open Google Ads Editor and sign in to the Ceedmart ad account.
2. Import `export/1-…` to `7-…` in order (Account → Import → From file).
3. Review, then Post. Everything arrives **paused**.

Performance Max is set up later: it needs the Merchant Center feed
(`https://ceedmart.com/api/feeds/google-merchant`) and some conversion data first.

## Managing from Claude Code (push, report)

This needs a Google Ads API developer token (manager account → Admin → API
Center) and an OAuth client in the `ceedmart` GCP project. Credentials go in
`google-ads.yaml` here. That file is gitignored: never commit it or paste it in chat.

Rules: reading and reporting are free; any change to spend, budget or status
needs the owner's explicit OK.
