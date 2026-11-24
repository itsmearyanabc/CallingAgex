-- =====================================================================================
-- Calling Agex — one-time bootstrap inside the shared ARMEDIAS Supabase project.
--
-- Run ONCE as the `postgres` user in the Supabase SQL editor (Dashboard → SQL editor).
-- It only CREATES new Calling Agex objects. It does not alter, read or grant anything
-- on existing ARMEDIAS schemas or tables. Safe to re-run (idempotent).
--
-- Afterwards, set the role's password separately (do not save it in this file):
--   alter role callingagex_app with password '<generate a long random password>';
-- =====================================================================================

-- 1. Dedicated login role. Not a superuser, cannot create databases or roles, cannot
--    bypass RLS, and is capped at 15 connections so it can never starve ARMEDIAS.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'callingagex_app') then
    create role callingagex_app
      login nosuperuser nocreatedb nocreaterole noreplication nobypassrls
      connection limit 15;
  end if;
end
$$;

-- Lets the admin (postgres) create schemas owned by this role and manage its defaults.
-- This gives postgres access to Calling Agex objects; it gives callingagex_app nothing extra.
grant callingagex_app to postgres;

-- Runaway-query protection, scoped to this role only.
alter role callingagex_app set statement_timeout = '30s';
alter role callingagex_app set idle_in_transaction_session_timeout = '60s';
alter role callingagex_app set lock_timeout = '10s';
alter role callingagex_app set search_path = callingagex, extensions;

-- 2. Isolated schemas, owned by the app role.
--    callingagex      → application tables
--    callingagex_jobs → background job queue (pg-boss)
create schema if not exists callingagex authorization callingagex_app;
create schema if not exists callingagex_jobs authorization callingagex_app;
alter schema callingagex owner to callingagex_app;
alter schema callingagex_jobs owner to callingagex_app;

-- Nobody else gets access to the Calling Agex schemas. They are NOT added to the
-- Supabase Data API "exposed schemas", so the public anon key cannot reach them.
revoke all on schema callingagex from public;
revoke all on schema callingagex_jobs from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema callingagex, callingagex_jobs from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema callingagex, callingagex_jobs from authenticated';
  end if;
end
$$;

-- 3. Extensions used by Calling Agex. Supabase keeps extensions in the `extensions`
--    schema; most are already enabled. CREATE ... IF NOT EXISTS leaves existing ones alone.
create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;
create extension if not exists pg_trgm with schema extensions;
grant usage on schema extensions to callingagex_app;

-- 4b. Row-level-security role. The API switches to it (SET LOCAL ROLE) for every customer
--     request, so Postgres itself enforces that users only see their own organization's rows.
--     It cannot log in and has no access outside the callingagex schema.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'callingagex_user') then
    create role callingagex_user
      nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end
$$;
grant callingagex_user to callingagex_app;
grant usage on schema callingagex to callingagex_user;
grant usage on schema extensions to callingagex_user;

-- 4. Functions created by the app role are not executable by PUBLIC by default.
alter default privileges for role callingagex_app in schema callingagex
  revoke execute on functions from public;
alter default privileges for role callingagex_app in schema callingagex_jobs
  revoke execute on functions from public;
