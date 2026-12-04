-- Migration: 20261204_000002_add_prediction_owner.sql
-- Description: Owner of each prediction (guest browser or Steam user)
-- Created: 2026-12-04
-- Dependencies: 20261204_000001_add_users.sql

-- NULL = saved before users existed. The Steam account in OWNER_STEAM_ID takes them on sign-in, until then they are visible to everyone when OWNER_STEAM_ID is not set
ALTER TABLE predictions ADD COLUMN user_id INTEGER REFERENCES users(user_id);

CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(user_id);
