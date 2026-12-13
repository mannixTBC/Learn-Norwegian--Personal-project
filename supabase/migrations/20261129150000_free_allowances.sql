-- Probe gratuite o singură dată (situație, dialog liber, Live) și verificarea
-- zilnică de pronunție. Accesul se face numai prin funcții SECURITY DEFINER,
-- apelate de backend cu service role.

create table if not exists public.free_allowances (
  user_id uuid not null references auth.users(id) on delete cascade,
  feature text not null check (feature in ('situation', 'free_dialog', 'live_trial', 'pronunciation')),
  period text not null,
  session_id text,
  attempts smallint not null default 1,
  created_at timestamptz not null default now(),
  primary key (user_id, feature, period)
);

alter table public.free_allowances enable row level security;
revoke all on table public.free_allowances from public, anon, authenticated;

create or replace function public.check_free_allowance(p_user uuid, p_feature text, p_session text)
returns table (allowed boolean, reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_premium boolean;
  v_period text := case when p_feature = 'pronunciation'
    then to_char(now() at time zone 'utc', 'YYYY-MM-DD') else 'once' end;
  v_row public.free_allowances;
begin
  select coalesce(bool_or(p.plan = 'premium' and (p.premium_until is null or p.premium_until > now() - interval '3 days')), false)
    into v_premium from public.profiles p where p.id = p_user;
  if v_premium then
    return query select true, 'premium'::text;
    return;
  end if;

  select * into v_row from public.free_allowances f
    where f.user_id = p_user and f.feature = p_feature and f.period = v_period;
  if not found then
    return query select true, 'available'::text;
  elsif v_row.session_id is not null and v_row.session_id = p_session then
    return query select true, 'resume'::text;
  elsif p_feature = 'live_trial' and v_row.attempts < 2
    and v_row.created_at > now() - interval '10 minutes' then
    return query select true, 'retry_available'::text;
  else
    return query select false, 'used'::text;
  end if;
end;
$$;

create or replace function public.consume_free_allowance(p_user uuid, p_feature text, p_session text)
returns table (allowed boolean, reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_premium boolean;
  v_period text := case when p_feature = 'pronunciation'
    then to_char(now() at time zone 'utc', 'YYYY-MM-DD') else 'once' end;
  v_row public.free_allowances;
  v_inserted integer;
begin
  select coalesce(bool_or(p.plan = 'premium' and (p.premium_until is null or p.premium_until > now() - interval '3 days')), false)
    into v_premium from public.profiles p where p.id = p_user;
  if v_premium then
    return query select true, 'premium'::text;
    return;
  end if;

  insert into public.free_allowances (user_id, feature, period, session_id)
    values (p_user, p_feature, v_period, p_session)
    on conflict (user_id, feature, period) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 1 then
    return query select true, 'trial'::text;
    return;
  end if;

  select * into v_row from public.free_allowances f
    where f.user_id = p_user and f.feature = p_feature and f.period = v_period
    for update;
  if not found then
    return query select false, 'used'::text;
  elsif v_row.session_id is not null and v_row.session_id = p_session then
    return query select true, 'resume'::text;
  elsif p_feature = 'live_trial' and v_row.attempts < 2
    and v_row.created_at > now() - interval '10 minutes' then
    update public.free_allowances f
      set attempts = 2, session_id = p_session
      where f.user_id = p_user and f.feature = p_feature and f.period = v_period;
    return query select true, 'retry'::text;
  else
    return query select false, 'used'::text;
  end if;
end;
$$;

create or replace function public.release_free_allowance(p_user uuid, p_feature text, p_session text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.free_allowances f
    where f.user_id = p_user
      and f.feature = p_feature
      and f.period = case when p_feature = 'pronunciation'
        then to_char(now() at time zone 'utc', 'YYYY-MM-DD') else 'once' end
      and f.session_id = p_session
      and f.attempts = 1;
end;
$$;

create or replace function public.free_allowance_status(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan text;
  v_until timestamptz;
  v_premium boolean := false;
  v_today text := to_char(now() at time zone 'utc', 'YYYY-MM-DD');
  v_result jsonb;
begin
  select p.plan, p.premium_until into v_plan, v_until from public.profiles p where p.id = p_user;
  v_premium := coalesce(v_plan = 'premium' and (v_until is null or v_until > now() - interval '3 days'), false);

  select jsonb_build_object(
    'premium', v_premium,
    'premiumUntil', case when v_premium then v_until else null end
  ) || coalesce((
    select jsonb_object_agg(
      feature,
      jsonb_build_object('used', exists (
        select 1 from public.free_allowances f
        where f.user_id = p_user and f.feature = feature.feature
          and f.period = case when feature.feature = 'pronunciation' then v_today else 'once' end
          and (feature.feature <> 'live_trial'
            or f.attempts >= 2 or f.created_at <= now() - interval '10 minutes')
      ), 'sessionId', (
        select f.session_id from public.free_allowances f
        where f.user_id = p_user and f.feature = feature.feature
          and f.period = case when feature.feature = 'pronunciation' then v_today else 'once' end
      ))
    )
    from (values ('situation'), ('free_dialog'), ('live_trial'), ('pronunciation')) as feature(feature)
  ), '{}'::jsonb)
  into v_result;
  return v_result;
end;
$$;

revoke all on function public.check_free_allowance(uuid, text, text) from public, anon, authenticated;
revoke all on function public.consume_free_allowance(uuid, text, text) from public, anon, authenticated;
revoke all on function public.release_free_allowance(uuid, text, text) from public, anon, authenticated;
revoke all on function public.free_allowance_status(uuid) from public, anon, authenticated;
grant execute on function public.check_free_allowance(uuid, text, text) to service_role;
grant execute on function public.consume_free_allowance(uuid, text, text) to service_role;
grant execute on function public.release_free_allowance(uuid, text, text) to service_role;
grant execute on function public.free_allowance_status(uuid) to service_role;
