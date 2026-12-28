-- Goals and body measurements (docs/goals-and-diet.md, Phase 1).
--
-- body_measurements: one reading of one thing (weight_kg, body_fat_pct,
-- waist_cm, or any other name), logged by hand through Claude or imported
-- from Apple Health. source_sample_id is the source's own id (the HealthKit
-- sample UUID), so importing the same sample again changes nothing.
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
