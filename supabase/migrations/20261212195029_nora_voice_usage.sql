-- Server-only accounting. Billing periods are UTC calendar months.
create table public.nl_live_usage (
  session_id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  period_start date not null,
  trial boolean not null,
  reserved_at timestamptz not null default now(),
  connected_at timestamptz,
  max_seconds integer not null check (max_seconds between 1 and 1200),
  used_seconds integer check (used_seconds between 0 and max_seconds)
);
create index nl_live_usage_owner_period on public.nl_live_usage(owner_id,period_start);
alter table public.nl_live_usage enable row level security;
revoke all on public.nl_live_usage from public, anon, authenticated;
grant select, insert, update, delete on public.nl_live_usage to service_role;

-- An open call holds its full allowance until the app ends it. A missing
-- disconnect cannot grant another 20 minutes. All events use server time.
create function public.nl_meter_voice(p_owner uuid, p_action text, p_session uuid default null, p_trial boolean default false)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  t timestamptz := clock_timestamp();
  period date := date_trunc('month', t at time zone 'UTC')::date;
  spent int;
  seconds int;
  released boolean := false;
  item public.nl_live_usage%rowtype;
begin
  if p_owner is null or p_action is null or p_action not in ('status','reserve','connect','finish','cancel','feedback')
    or (p_action <> 'status' and p_session is null) then raise exception 'Invalid metering event'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner::text, 73921));
  if p_action in ('connect','finish','cancel','feedback') then
    select * into item from public.nl_live_usage where owner_id=p_owner and session_id=p_session for update;
    if not found then return jsonb_build_object('missing', true); end if;
    if item.used_seconds is null then
      if p_action='connect' and item.connected_at is null then
        update public.nl_live_usage set connected_at=t where session_id=p_session returning * into item;
      elsif p_action='cancel' and item.connected_at is null then
        update public.nl_live_usage set used_seconds=0 where session_id=p_session returning * into item;
        released := item.trial;
      elsif p_action='finish' then
        seconds := greatest(1,least(item.max_seconds,ceil(extract(epoch from t-coalesce(item.connected_at,item.reserved_at)))::int));
        update public.nl_live_usage set used_seconds=seconds where session_id=p_session returning * into item;
      end if;
    end if;
  end if;
  select coalesce(sum(coalesce(used_seconds,max_seconds)),0)::int into spent
    from public.nl_live_usage where owner_id=p_owner and period_start=period and not trial;
  if p_action='reserve' then
    seconds := case when p_trial then 180 else greatest(0,least(1200,24000-spent)) end;
    if seconds>0 then
      insert into public.nl_live_usage(session_id,owner_id,period_start,trial,reserved_at,max_seconds)
        values(p_session,p_owner,period,p_trial,t,seconds) returning * into item;
      if not p_trial then spent:=spent+seconds; end if;
    end if;
  end if;
  return jsonb_build_object('metered',true,'limitSeconds',24000,'usedSeconds',spent,
    'remainingSeconds',greatest(0,24000-spent),'periodEnd',(period + interval '1 month')::date,
    'maxSeconds',coalesce(item.max_seconds,0),'durationSeconds',item.used_seconds,'releaseTrial',released);
end;
$$;
revoke all on function public.nl_meter_voice(uuid,text,uuid,boolean) from public, anon, authenticated;
grant execute on function public.nl_meter_voice(uuid,text,uuid,boolean) to service_role;

-- Requests are reserved by consume_chat_quota. Only the trusted service can
-- reverse a failed reservation. Keep the usage record and real provider costs.
create function public.nl_refund_chat_request(p_owner uuid,p_day date)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.chat_daily_usage set request_count=request_count-1, updated_at=now()
    where user_id=p_owner and usage_date=p_day and request_count>0;
  return found;
end;
$$;
revoke all on function public.nl_refund_chat_request(uuid,date) from public, anon, authenticated;
grant execute on function public.nl_refund_chat_request(uuid,date) to service_role;
