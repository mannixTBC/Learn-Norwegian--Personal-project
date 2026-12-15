-- Both webhook writers call one transaction. Keep only ordering/entitlement
-- metadata (never payloads, emails, tokens or payment credentials).
create table public.nl_billing_events (
  owner_id uuid not null references public.profiles(id) on delete cascade,
  provider text not null check (provider in ('stripe','revenuecat','legacy')),
  subscription_key text not null,
  event_id text not null,
  event_ms bigint not null,
  purchase_ms bigint,
  transaction_id text,
  active boolean not null,
  valid_until timestamptz,
  seq bigint generated always as identity,
  primary key (owner_id,provider,event_id)
);
create index nl_billing_latest on public.nl_billing_events
  (owner_id,provider,subscription_key,event_ms desc,seq desc);
alter table public.nl_billing_events enable row level security;
revoke all on public.nl_billing_events from public,anon,authenticated;
grant select,insert on public.nl_billing_events to service_role;

create function public.nl_apply_billing_event(
  p_owner uuid, p_provider text, p_subscription text, p_event_id text,
  p_event_ms bigint, p_active boolean, p_until timestamptz, p_details jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  prev public.nl_billing_events%rowtype;
  old_plan text;
  old_until timestamptz;
  purchase_ms bigint := (p_details->>'purchase_ms')::bigint;
  txn text := p_details->>'transaction_id';
  revoked boolean := coalesce((p_details->>'revoked')::boolean,false);
  stripe_status text := p_details->>'status';
  lifetime boolean;
  latest_until timestamptz;
begin
  if p_provider not in ('stripe','revenuecat') or nullif(p_subscription,'') is null
     or nullif(p_event_id,'') is null or coalesce(p_event_ms,0)<=0 or p_active is null then
    raise exception 'Invalid billing event';
  end if;
  -- Serialize both providers on the same profile, including the first event.
  select plan,premium_until into old_plan,old_until from public.profiles where id=p_owner for update;
  if not found then return false; end if;
  if exists(select from public.nl_billing_events where owner_id=p_owner and provider=p_provider and event_id=p_event_id)
    then return false; end if;
  select * into prev from public.nl_billing_events
   where owner_id=p_owner and provider=p_provider and subscription_key=p_subscription
   order by event_ms desc,seq desc limit 1;
  if prev.event_ms>p_event_ms then return false; end if;
  if p_provider='revenuecat' then
    -- A late expiration for another transaction cannot end the current cycle.
    if purchase_ms<prev.purchase_ms or
       (prev.active and not p_active and txn<>prev.transaction_id and
          (purchase_ms is null or prev.purchase_ms is null or purchase_ms<=prev.purchase_ms)) or
       (prev.event_ms=p_event_ms and not prev.active and p_active and
          coalesce(purchase_ms,0)<=coalesce(prev.purchase_ms,0)) then return false; end if;
    if prev.active and (p_until<prev.valid_until or (not p_active and p_until is null)) and not revoked
       and not (not p_active and txn is not null and txn is not distinct from prev.transaction_id) and
       coalesce(purchase_ms,0)<=coalesce(prev.purchase_ms,0) then return false; end if;
    -- Before the first mobile webhook, an existing finite plan has no
    -- transaction identity. Do not shorten it on a stale, ordinary expiry.
    if not exists(select from public.nl_billing_events where owner_id=p_owner and provider='revenuecat') then
      select max(valid_until) into latest_until from public.nl_billing_events where owner_id=p_owner and provider='legacy';
      if old_plan='premium' then latest_until:=greatest(latest_until,old_until); end if;
      if latest_until>now() and not revoked and (not p_active or p_until<latest_until) then return false; end if;
    end if;
  else
    if stripe_status is null or (stripe_status in ('active','trialing'))<>p_active then
      raise exception 'Invalid Stripe state';
    end if;
    -- A stale retrieve can finish after a cancellation in the same Stripe
    -- second. A terminal subscription cannot be resumed under the same ID.
    if prev.event_ms=p_event_ms and p_active and exists(
      select from public.subscriptions where user_id=p_owner and stripe_subscription_id=p_subscription
       and status in ('canceled','incomplete_expired')
    ) then return false; end if;
    -- Preserve a finite pre-migration mobile subscription across Stripe changes.
    if old_plan='premium' and old_until>now() and not exists(select from public.nl_billing_events where owner_id=p_owner) then
      insert into public.nl_billing_events(owner_id,provider,subscription_key,event_id,event_ms,active,valid_until)
      values(p_owner,'legacy','legacy','legacy',0,true,old_until);
    end if;
    insert into public.customers(user_id,stripe_customer_id) values(p_owner,p_details->>'customer')
      on conflict(user_id) do update set stripe_customer_id=excluded.stripe_customer_id;
    insert into public.subscriptions as s(user_id,stripe_subscription_id,stripe_price_id,status,current_period_end,cancel_at_period_end)
      values(p_owner,p_subscription,p_details->>'price',stripe_status,p_until,coalesce((p_details->>'cancel_at_period_end')::boolean,false))
      on conflict(stripe_subscription_id) do update set stripe_price_id=excluded.stripe_price_id,
        status=excluded.status,current_period_end=excluded.current_period_end,cancel_at_period_end=excluded.cancel_at_period_end
        where s.user_id=excluded.user_id;
    if not found then raise exception 'Subscription owner mismatch'; end if;
  end if;

  insert into public.nl_billing_events(owner_id,provider,subscription_key,event_id,event_ms,purchase_ms,transaction_id,active,valid_until)
    values(p_owner,p_provider,p_subscription,p_event_id,p_event_ms,purchase_ms,txn,p_active,p_until);
  with latest as (
    select distinct on (subscription_key) active,valid_until from public.nl_billing_events
     where owner_id=p_owner and provider='revenuecat' order by subscription_key,event_ms desc,seq desc
  ), mobile as (
    select valid_until from latest where active
    union all select valid_until from public.nl_billing_events where owner_id=p_owner and provider='legacy'
      and not exists(select from latest)
  )
  select coalesce(bool_or(valid_until is null),false),max(valid_until) into lifetime,latest_until
    from mobile where valid_until is null or valid_until>now();
  lifetime:=lifetime or exists(select from public.subscriptions where user_id=p_owner and status in ('active','trialing'));
  update public.profiles set plan=case when lifetime or latest_until is not null then 'premium' else 'free' end,
    premium_until=case when not lifetime then latest_until end where id=p_owner;
  return true;
end;
$$;
revoke execute on function public.nl_apply_billing_event(uuid,text,text,text,bigint,boolean,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.nl_apply_billing_event(uuid,text,text,text,bigint,boolean,timestamptz,jsonb) to service_role;
