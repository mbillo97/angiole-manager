begin;

alter table public.manager_records enable row level security;
alter table public.manager_records force row level security;

revoke all on public.manager_records from public, anon, authenticated;
grant select, insert on public.manager_records to authenticated;

-- Restrictive policies are combined with AND, including when another
-- permissive policy already exists on the table.
drop policy if exists angiole_owner_boundary on public.manager_records;
create policy angiole_owner_boundary on public.manager_records
  as restrictive for all to public
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

drop policy if exists angiole_owner_read on public.manager_records;
create policy angiole_owner_read on public.manager_records
  for select to authenticated using ((select auth.uid()) = owner_id);

drop policy if exists angiole_owner_append on public.manager_records;
create policy angiole_owner_append on public.manager_records
  for insert to authenticated with check ((select auth.uid()) = owner_id);

create index if not exists manager_records_owner_id_id_idx
  on public.manager_records (owner_id, id);

commit;
