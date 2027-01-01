-- Meals and daily nutrition targets (docs/goals-and-diet.md, Phase 2).
-- Only adds things, and is safe to run twice.
--
-- meals: one meal, with its items inside the row as a JSON list. Why not a
-- table of items: PostgREST runs each request as its own transaction, so a
-- meal and its items in two tables would need a database function to save
-- them together. In one row, a save or an edit is a single insert or update:
-- it happens completely or not at all, and an item can't exist without its
-- meal or sit on someone else's. Items are only ever read with their meal.
--   Each item: { name, amount, kcal, protein_g, carbs_g, fat_g, from_label }.
--   They hold what the person ate. For part of a bigger dish, share_ate and
--   share_of say which part (1 of 4) and the items are already cut down to it.
--   Totals are never stored: they're always added up from the items.
--   eaten_on and eaten_time are the day and the time on the person's own clock
--   when they ate, so a late snack stays on its day whatever the clocks or the
--   person's travels do later.
--
-- nutrition_targets: daily targets that apply from effective_from until the
-- next row. Changing them on a later day adds a row, so earlier days keep the
-- targets they had. Null means no target for that number.
--
-- Both are private to their owner: row level security limits every row to
-- auth.uid(), and deleting the person deletes their rows.

-- The rules for a meal's items (the connector checks them first, with friendlier messages).
create or replace function public.meal_items_ok(items jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  item jsonb;
  field text;
  kcal numeric := 0;
begin
  if jsonb_typeof(items) is distinct from 'array' then return false; end if;
  if jsonb_array_length(items) not between 1 and 30 then return false; end if;
  for item in select value from jsonb_array_elements(items) loop
    if jsonb_typeof(item) <> 'object' then return false; end if;
    foreach field in array array['name', 'amount'] loop
      if jsonb_typeof(item -> field) is distinct from 'string' then return false; end if;
      if char_length(btrim(item ->> field)) not between 1 and 120 then return false; end if;
    end loop;
    foreach field in array array['kcal', 'protein_g', 'carbs_g', 'fat_g'] loop
      if jsonb_typeof(item -> field) is distinct from 'number' then return false; end if;
      if (item ->> field)::numeric < 0 then return false; end if;
    end loop;
    if jsonb_typeof(item -> 'from_label') is distinct from 'boolean' then return false; end if;
    kcal := kcal + (item ->> 'kcal')::numeric;
  end loop;
  return kcal <= 5000;
end $$;

create table if not exists public.meals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references next_auth.users(id) on delete cascade,
  eaten_on date not null,
  eaten_time time not null,
  slot text not null check (slot in ('breakfast', 'lunch', 'dinner', 'snack')),
  dish text not null check (char_length(btrim(dish)) between 1 and 120),
  description text check (char_length(description) <= 500),
  items jsonb not null check (public.meal_items_ok(items)),
  -- How sure the estimate is. Only a meal whose numbers all came from labels may leave it out.
  confidence text check (confidence in ('low', 'medium', 'high')),
  share_ate numeric,
  share_of numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint meals_estimate_has_confidence
    check (confidence is not null or not items @> '[{"from_label": false}]'::jsonb),
  constraint meals_share check (
    (share_ate is null and share_of is null)
    or (share_ate is not null and share_of is not null and share_ate > 0 and share_ate <= share_of))
);
create index if not exists idx_meals_user_day on public.meals(user_id, eaten_on);

create table if not exists public.nutrition_targets (
  user_id uuid not null references next_auth.users(id) on delete cascade,
  effective_from date not null,
  kcal numeric check (kcal between 1200 and 6000),
  protein_g numeric check (protein_g >= 0),
  carbs_g numeric check (carbs_g >= 0),
  fat_g numeric check (fat_g >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, effective_from)
);

alter table public.meals enable row level security;
alter table public.nutrition_targets enable row level security;

drop policy if exists "Users manage own meals" on public.meals;
create policy "Users manage own meals" on public.meals
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "Users manage own nutrition targets" on public.nutrition_targets;
create policy "Users manage own nutrition targets" on public.nutrition_targets
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.meals, public.nutrition_targets to authenticated;
