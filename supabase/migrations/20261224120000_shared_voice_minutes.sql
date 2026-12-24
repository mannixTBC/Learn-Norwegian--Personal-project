-- Practical situations, turn-by-turn dialogue and level tests draw on the same monthly
-- minutes as Live, for the whole account and every course. Seconds only: no
-- text, audio or language is stored here.
create table public.nl_dialogue_usage (
  owner_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  command_id text not null check (length(command_id) between 1 and 100),
  period_start date not null,
  seconds integer not null check (seconds between 1 and 900),
  created_at timestamptz not null default now(),
  primary key (owner_id, session_id, command_id)
);
create index nl_dialogue_usage_owner_period on public.nl_dialogue_usage(owner_id,period_start);
alter table public.nl_dialogue_usage enable row level security;
revoke all on public.nl_dialogue_usage from public, anon, authenticated;
grant select, insert, update, delete on public.nl_dialogue_usage to service_role;

-- One row per saved turn: a repeated command is never counted twice.
create function public.nl_record_dialogue_usage(p_owner uuid, p_session uuid, p_command text, p_seconds integer)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.nl_dialogue_usage(owner_id,session_id,command_id,period_start,seconds)
    values(p_owner,p_session,p_command,date_trunc('month', clock_timestamp() at time zone 'UTC')::date,p_seconds)
    on conflict do nothing;
  return found;
end;
$$;
revoke all on function public.nl_record_dialogue_usage(uuid,uuid,text,integer) from public, anon, authenticated;
grant execute on function public.nl_record_dialogue_usage(uuid,uuid,text,integer) to service_role;

-- As before, except that the spent seconds include dialogue turns. The status,
-- the size of the next Live call and its refusal all follow from that sum.
create or replace function public.nl_meter_voice(p_owner uuid, p_action text, p_session uuid default null, p_trial boolean default false)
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
  select coalesce(sum(coalesce(l.used_seconds,l.max_seconds)),0)::int into spent
    from public.nl_live_usage l where l.owner_id=p_owner and l.period_start=period and not l.trial;
  spent := spent + (select coalesce(sum(d.seconds),0)::int
    from public.nl_dialogue_usage d where d.owner_id=p_owner and d.period_start=period);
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
