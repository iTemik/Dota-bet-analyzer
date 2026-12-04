-- Migration: 20261204_000003_add_user_opendota_key.sql
-- Description: A Steam user's own OpenDota API key, used once the free daily budget is spent
-- Created: 2026-12-04
-- Dependencies: 20261204_000001_add_users.sql

-- Encrypted with a key derived from SECRET_KEY (backend/key_vault.py), NULL = no key
ALTER TABLE users ADD COLUMN opendota_key TEXT;
