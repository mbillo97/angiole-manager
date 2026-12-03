-- Run after the migration from the Supabase SQL editor or a privileged psql
-- connection. All test users and records are rolled back.
begin;

insert into auth.users (id) values
  ('a1091e00-0000-4000-8000-000000000001'),
  ('a1091e00-0000-4000-8000-000000000002');

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1091e00-0000-4000-8000-000000000001', true);
insert into public.manager_records (id, owner_id, module, data)
values ('a1091e00-0000-4000-8000-000000000011', auth.uid(), 'Etichette', '{}');

do $$
begin
  if not exists (select from public.manager_records where id = 'a1091e00-0000-4000-8000-000000000011') then
    raise exception 'Owner cannot see their record';
  end if;
  begin
    insert into public.manager_records (id, owner_id, module, data)
    values ('a1091e00-0000-4000-8000-000000000012',
      'a1091e00-0000-4000-8000-000000000002', 'Etichette', '{}');
    raise exception 'Owner spoofing succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.manager_records set data = '{"unauthorized":true}'
    where id = 'a1091e00-0000-4000-8000-000000000011';
    raise exception 'Update succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.manager_records where id = 'a1091e00-0000-4000-8000-000000000011';
    raise exception 'Delete succeeded';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claim.sub', 'a1091e00-0000-4000-8000-000000000002', true);
do $$
begin
  if exists (select from public.manager_records where id = 'a1091e00-0000-4000-8000-000000000011') then
    raise exception 'Cross-owner read succeeded';
  end if;
end $$;

reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
begin
  begin
    perform id from public.manager_records limit 1;
    raise exception 'Anonymous read succeeded';
  exception when insufficient_privilege then null;
  end;
end $$;

rollback;
