-- Goals and body measurements (docs/goals-and-diet.md, Phase 1).
--
-- body_measurements: one reading of one thing (weight_kg, body_fat_pct,
-- waist_cm, or any other name), logged by hand through Claude or imported
-- from Apple Health. source_sample_id is the source's own id (the HealthKit
-- sample UUID), so importing the same sample again changes nothing.
-- Deleting a reading logged by hand removes the row. Deleting an Apple Health
-- reading sets deleted_at instead: the row stays as a tombstone, so the next
-- import (which skips sample ids already saved) doesn't bring it back. Every
-- read filters on deleted_at is null.
--
-- goals: a target for a body measurement kind, an exercise's estimated 1RM,
-- or workouts per week. Progress is worked out when it's read, not stored.
--
-- Both are private to their owner: row level security limits every row to
-- auth.uid(), the same as workouts.

create table if not exists public.body_measurements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references next_auth.users(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z][a-z0-9_]{0,39}$'),
  value numeric not null check (value > 0 and value < 10000),
  measured_at timestamptz not null default now(),
  source text not null default 'manual' check (source in ('manual', 'apple_health')),
  source_sample_id text,
  note text,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_body_measurements_user_kind_time
  on public.body_measurements(user_id, kind, measured_at desc);
-- Not partial, so PostgREST upserts can name these columns in on_conflict.
-- Manual rows have no sample id; nulls never clash.
create unique index if not exists uq_body_measurements_source_sample
  on public.body_measurements(user_id, source, source_sample_id);

create table if not exists public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references next_auth.users(id) on delete cascade,
  -- A body measurement kind, 'exercise_1rm' (with exercise_id) or 'workouts_per_week'.
  metric text not null check (metric ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- Deleting an exercise never silently takes its goals: the trigger below
  -- moves a personal copy's goals to the built-in, and refuses to delete a
  -- custom exercise a goal uses. The cascade only applies when the whole
  -- account (and so every goal) is being deleted.
  exercise_id uuid references public.exercises(id) on delete cascade,
  -- Null when there was nothing to start from; progress then starts at the
  -- first value on record.
  start_value numeric,
  target_value numeric not null check (target_value >= 0 and target_value < 10000),
  target_date date,
  status text not null default 'active' check (status in ('active', 'achieved', 'dropped')),
  note text,
  started_at timestamptz not null default now(),
  achieved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint goals_exercise_for_1rm check ((metric = 'exercise_1rm') = (exercise_id is not null))
);
create index if not exists idx_goals_user on public.goals(user_id, created_at);
create index if not exists idx_goals_exercise on public.goals(exercise_id) where exercise_id is not null;
-- One active goal per metric (and exercise). The app and the connector also
-- treat a built-in exercise and the person's edited copy as one lift, which
-- an index can't express (the two have different ids); this catches the
-- exact duplicates, e.g. from two saves racing.
create unique index if not exists uq_goals_one_active
  on public.goals(user_id, metric, coalesce(exercise_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'active';

-- Before an exercise is deleted:
-- * A personal copy (parent_exercise_id set) is going because of "reset to
--   default": its goals move to the built-in it copied. If the built-in already
--   has an active goal for the same metric, the copy's active goal is marked
--   dropped rather than clash with it; nothing is deleted.
-- * Any other exercise a goal uses is not deleted: the error says why, and the
--   web app, the iPhone app and PostgREST callers show it.
-- * When the owner's account is being deleted (their user row is already
--   gone), the goals go with it through the cascade.
-- Security definer so it can see next_auth.users; it only touches goals that
-- point at the exercise being deleted, which row level security already let
-- the caller delete.
create or replace function public.goals_follow_deleted_exercise() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.goals where exercise_id = old.id) then
    return old;
  end if;
  if old.parent_exercise_id is not null then
    update public.goals g set status = 'dropped', updated_at = now()
     where g.exercise_id = old.id and g.status = 'active'
       and exists (select 1 from public.goals o
                    where o.user_id = g.user_id and o.metric = g.metric and o.status = 'active'
                      and o.exercise_id = old.parent_exercise_id);
    update public.goals set exercise_id = old.parent_exercise_id, updated_at = now() where exercise_id = old.id;
    return old;
  end if;
  if old.user_id is not null and not exists (select 1 from next_auth.users where id = old.user_id) then
    return old;
  end if;
  raise exception 'This exercise has a 1RM goal, so it can''t be deleted. Delete that goal first.'
    using errcode = 'foreign_key_violation', hint = 'Delete or change the goal, then delete the exercise.';
end $$;

drop trigger if exists goals_follow_deleted_exercise on public.exercises;
create trigger goals_follow_deleted_exercise before delete on public.exercises
  for each row execute function public.goals_follow_deleted_exercise();
revoke all on function public.goals_follow_deleted_exercise() from public;

alter table public.body_measurements enable row level security;
alter table public.goals enable row level security;

do $$ begin
  create policy "Users manage own body measurements" on public.body_measurements
    for all to authenticated
    using (user_id = auth.uid()) with check (user_id = auth.uid());

  create policy "Users manage own goals" on public.goals
    for all to authenticated
    using (user_id = auth.uid()) with check (user_id = auth.uid());
exception when duplicate_object then null; end $$;

grant select, insert, update, delete on public.body_measurements, public.goals to authenticated;
