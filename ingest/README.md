# La Iguana Ingestion and Backend Workers

Python 3 pipeline for live data collection, classification, daily rollups, alerts, and reports. The only pip package is the Anthropic SDK (`pip install -r ingest/requirements.txt`), used for `--use-llm`; self-tests and dry runs work without it.

## Environment Variables

Set these variables in the environment, `.env.local` or `.env` (never another project's keys):

- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (required for live database writes)
- `TWITTERAPI_IO_KEY` (for X)
- `ENSEMBLEDATA_KEY` (for Instagram and TikTok)
- `APIFY_API_KEY` (for YouTube)
- `BRIGHTDATA_KEY` (for Facebook)
- `ANTHROPIC_API_KEY` (optional, for `--use-llm`: sentiment with `claude-haiku-5-5`, narrativa naming with `claude-sonnet-5-5`; override with `ANTHROPIC_SENTIMENT_MODEL` / `ANTHROPIC_NARRATIVAS_MODEL`)
- `RESEND_API_KEY` (optional, for `--send-email` report delivery)

## Commands

Run from `/Users/alejandrohernandez/dev/la-iguana/app`:

```bash
# 1. Verify wiring offline (no API calls, no database writes)
python3 -m ingest.run --selftest

# 2. Dry run on a real campaign (loads campaign config, zero paid spend)
python3 -m ingest.run --campaign <campana_id> --platforms all --hours 24 --dry-run

# 3. Live run for News and X with a $2.00 spend cap
python3 -m ingest.run --campaign <campana_id> --platforms news,x --hours 24 --max-spend 2.0

# 4. Live run for all 6 platforms + classify + rollups + alerts + draft reports
python3 -m ingest.run --campaign <campana_id> --platforms all --hours 24 --max-spend 5.0
```
