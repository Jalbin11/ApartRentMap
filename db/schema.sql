-- ApartRentMap D1 schema (DFW pilot).
-- Local:  npm run db:migrate:local
-- Remote: npx wrangler d1 execute apartrentmap-db --remote --file=db/schema.sql
-- All statements are additive (IF NOT EXISTS), so rerunning is safe.

-- Census block groups (ACS 2020-2024 5-year), loaded by scripts/build-dfw.mjs.
CREATE TABLE IF NOT EXISTS bg (
  geoid      TEXT PRIMARY KEY,   -- 12-digit block group GEOID
  county     TEXT NOT NULL,
  zip        TEXT,               -- ZIP (ZCTA) with the most land overlap of its tract
  lat        REAL NOT NULL,      -- 2020 center of population
  lon        REAL NOT NULL,
  rent       REAL,               -- B25064 median gross rent, all unit sizes
  rent_moe   REAL,               -- 90% margin of error
  value      REAL,               -- B25077 median owner-reported home value
  value_moe  REAL,
  households INTEGER,
  renters    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_bg_zip ON bg(zip);

-- H3 res-8 display cells (~0.7 km2), each mapped to its nearest block group.
CREATE TABLE IF NOT EXISTS hex (
  h3       TEXT PRIMARY KEY,
  lat      REAL NOT NULL,
  lon      REAL NOT NULL,
  bg_geoid TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hex_lat ON hex(lat);

-- Per-ZIP public layers, loaded by scripts/build-dfw.mjs.
CREATE TABLE IF NOT EXISTS zip_stats (
  zip              TEXT PRIMARY KEY,
  lat              REAL,
  lon              REAL,
  renters          INTEGER,
  safmr_json       TEXT,          -- HUD FY2026 SAFMR by bedrooms
  appraisal_json   TEXT,          -- appraisal district roll-up (not sale prices)
  zillow_json      TEXT           -- Zillow ZORI rent + ZHVI value (free research CSVs)
);

-- Anonymous crowd reports: what people pay (form) or listing prices (paste).
-- No names, emails, addresses or IPs: location is the H3 cell only.
CREATE TABLE IF NOT EXISTS reports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  h3         TEXT NOT NULL,
  zip        TEXT,
  beds       INTEGER NOT NULL,     -- 0 = studio, 4 = 4+
  rent       REAL NOT NULL,
  kind       TEXT NOT NULL,        -- 'paid' (form) | 'asking' (pasted listing)
  move_in    TEXT,                 -- 'YYYY-MM', form only
  ip_hash    TEXT NOT NULL,        -- salted SHA-256, for spam limits only
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_h3 ON reports(h3);
CREATE INDEX IF NOT EXISTS idx_reports_ip ON reports(ip_hash, created_at);

-- Optional data providers (src/dataSources/providers.js). Empty in the $0 pilot.
CREATE TABLE IF NOT EXISTS provider_stats (
  provider TEXT NOT NULL,
  zip      TEXT NOT NULL,
  month    TEXT NOT NULL,          -- 'YYYY-MM' fetched
  json     TEXT NOT NULL,          -- { n, updated, beds: { 0..4: { median, n } } }
  PRIMARY KEY (provider, zip)
);

-- Hard monthly cap per provider (src/lib/providerBudget.js).
CREATE TABLE IF NOT EXISTS provider_usage (
  provider TEXT NOT NULL,
  month    TEXT NOT NULL,          -- 'YYYY-MM' (UTC)
  calls    INTEGER NOT NULL,
  PRIMARY KEY (provider, month)
);

CREATE TABLE IF NOT EXISTS usage_counters (
  event      TEXT PRIMARY KEY,
  count      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);
