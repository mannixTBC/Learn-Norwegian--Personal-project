-- Keep transcripts, lesson records and revisions intact on explicit memory reset.
begin;
create function public.nl_forget_conversation_memory(p_owner uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if p_owner is null then raise exception 'INVALID_OWNER'; end if;
  update public.nl_conversation_v2_sessions
    set snapshot = case when snapshot->'memory'->>'disabled'='true'
          then jsonb_set(snapshot,'{memory}','{"disabled":true,"notes":[],"level":""}'::jsonb)
          else snapshot - 'memory' end,
        updated_at = clock_timestamp(),
        lease_token = null, lease_until = null, lease_command = null
    where owner_id = p_owner and snapshot ? 'memory';
  return true;
end;
$$;

-- A dictated turn can also be present in a reserved or failed command.
create function public.nl_purge_expired_voice_sessions()
returns void language sql security invoker set search_path='' as $$
  delete from public.nl_conversation_v2_sessions s
    where s.expires_at <= now() and exists (
      select 1 from public.nl_conversation_v2_commands c
      where c.session_id=s.id and c.payload->>'source'='voice'
    );
$$;

-- Session binding allows authenticated early hangup. No SDP or credentials.
create table public.nl_realtime_deadlines (
  session_id uuid not null unique,
  owner_id uuid references auth.users(id) on delete set null,
  call_id text primary key check (call_id ~ '^[A-Za-z0-9_-]{1,160}$'),
  expires_at timestamptz not null
);
create index nl_realtime_deadlines_expiry on public.nl_realtime_deadlines(expires_at);
alter table public.nl_realtime_deadlines enable row level security;
revoke all on public.nl_realtime_deadlines from public, anon, authenticated, service_role;
grant select, insert, delete on public.nl_realtime_deadlines to service_role;
revoke all on function public.nl_forget_conversation_memory(uuid), public.nl_purge_expired_voice_sessions() from public, anon, authenticated;
grant execute on function public.nl_forget_conversation_memory(uuid), public.nl_purge_expired_voice_sessions() to service_role;
commit;
