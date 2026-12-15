-- ============================================================================
-- Migration 1: Extensions, Schema Isolation, Least-Privilege Roles & Helpers
-- Target: Praise Sticker (Test_Sticker) PostgreSQL 17 Foundation
-- ============================================================================

BEGIN;

-- 1. Ensure `extensions` schema and cryptographic primitives (`pgcrypto`) exist
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 2. Create non-exposed private schema for credentials, tokens, and immutable audits
--    NOTE: `app_private` MUST NOT be added to PostgREST `db_schemas`.
CREATE SCHEMA IF NOT EXISTS app_private;

REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON SCHEMA app_private FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON SCHEMA app_private FROM authenticated';
    END IF;
END $$;

COMMENT ON SCHEMA app_private IS
    'Non-exposed internal security schema holding salted PIN hashes, hashed edit/confirmation tokens, and immutable audit logs.';

-- 3. Least-privilege application roles (NOLOGIN role hierarchy)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'praise_app_readonly') THEN
        CREATE ROLE praise_app_readonly NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'praise_app_runtime') THEN
        CREATE ROLE praise_app_runtime NOLOGIN;
    END IF;
END $$;

GRANT praise_app_readonly TO praise_app_runtime;

-- 4. Opt-in Data API privilege hardening on `public` schema
--    Prevents newly created tables/functions/sequences from being auto-exposed
--    without explicit per-object GRANT statements.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
       AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
       AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        ALTER DEFAULT PRIVILEGES IN SCHEMA public
            REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM PUBLIC, anon, authenticated;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public
            REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public
            REVOKE USAGE, SELECT ON SEQUENCES FROM PUBLIC, anon, authenticated;
    END IF;
END $$;

-- 5. Reusable UTC `updated_at` trigger function (SECURITY INVOKER, empty search_path)
CREATE OR REPLACE FUNCTION app_private.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := pg_catalog.timezone('utc', pg_catalog.now());
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION app_private.set_updated_at() IS
    'Reusable BEFORE UPDATE trigger enforcing UTC updated_at timestamps.';

COMMIT;
