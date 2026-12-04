-- Migration: 20261204_000001_add_users.sql
-- Description: Users who signed in with Steam (sign-in is optional)
-- Created: 2026-12-04
-- Dependencies: 20261022_000002_add_predictions.sql

-- steam_id = SteamID64 confirmed by Steam. It may be NULL so that guest users (browser cookie only) can be added later without rebuilding the table
CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY AUTOINCREMENT,
    steam_id INTEGER UNIQUE,
    created_at INTEGER NOT NULL
);
