-- Edu Studio v13: "Sign in with Microsoft" for teachers and staff.
-- Run this once in Supabase > SQL Editor > New query > Run. Safe to run again.
-- TeacherID sign-in keeps working. Nothing is deleted.

-- Which school Microsoft account belongs to which teacher code. Only the admin can read or change this table.
create table if not exists public.staff_logins (
  teacher_code text primary key references public.staff (teacher_code) on delete cascade on update cascade,
  email text not null unique,
  linked_at timestamptz not null default now()
);
alter table public.staff_logins enable row level security;
revoke all on public.staff_logins from anon;
grant select, insert, update, delete on public.staff_logins to authenticated;
drop policy if exists staff_logins_admin on public.staff_logins;
create policy staff_logins_admin on public.staff_logins for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- The email of the person signed in now, only when they really signed in through Microsoft.
create or replace function public._ms_email() returns text
language sql stable security definer set search_path = public, auth as $$
  select lower(btrim(i.identity_data ->> 'email'))
  from auth.identities i join auth.users u on u.id = i.user_id
  where i.user_id = auth.uid() and i.provider = 'azure' and u.email_confirmed_at is not null
    and coalesce(i.identity_data ->> 'email', '') <> ''
    and coalesce(auth.jwt() -> 'amr', '[]'::jsonb) @> '[{"method":"oauth"}]'::jsonb
  order by i.last_sign_in_at desc nulls last
  limit 1;
$$;
revoke all on function public._ms_email() from public, anon, authenticated;

-- Same check as before (code + passcode), plus the word @microsoft in place of a passcode,
-- which only works together with a Microsoft sign-in that is linked to that code.
create or replace function public._verify_teacher(p_code text, p_pass text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_code text;
begin
  if coalesce(btrim(p_code), '') = '' or coalesce(btrim(p_pass), '') = '' then return null; end if;
  if btrim(p_pass) = '@microsoft' then
    select l.teacher_code into v_code from public.staff_logins l
    where l.teacher_code = btrim(p_code) and l.email = public._ms_email();
    return v_code;
  end if;
  select s.teacher_code into v_code
  from public.staff s join public.staff_private sp on sp.teacher_code = s.teacher_code
  where s.teacher_code = btrim(p_code)
    and btrim(sp.teacher_id) <> ''
    and lower(btrim(sp.teacher_id)) = lower(btrim(p_pass));
  return v_code;
end $$;
revoke all on function public._verify_teacher(text, text) from public, anon, authenticated;

-- Who is signed in with Microsoft: { email, code }. code is empty until the account is linked.
create or replace function public.staff_microsoft_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('email', coalesce(e.email, ''), 'code', coalesce(l.teacher_code, ''))
  from (select public._ms_email() as email) e left join public.staff_logins l on l.email = e.email;
$$;

-- First time only: the teacher proves who they are with their code and TeacherID, and the account is linked.
create or replace function public.staff_microsoft_link(p_code text, p_pass text) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text; v_code text;
begin
  v_email := public._ms_email();
  if v_email is null then raise exception 'Sign in with Microsoft first'; end if;
  if btrim(coalesce(p_pass, '')) = '@microsoft' then raise exception 'Wrong teacher code or passcode'; end if;
  v_code := public._verify_teacher(p_code, p_pass);
  if v_code is null then raise exception 'Wrong teacher code or passcode'; end if;
  if exists (select 1 from public.staff_logins where teacher_code = v_code and email <> v_email) then
    raise exception 'That code is already linked to another Microsoft account. Ask the admin to remove the link first.';
  end if;
  if exists (select 1 from public.staff_logins where email = v_email and teacher_code <> v_code) then
    raise exception 'Your Microsoft account is already linked to another code. Ask the admin to remove the link first.';
  end if;
  insert into public.staff_logins (teacher_code, email) values (v_code, v_email) on conflict do nothing;
  if not exists (select 1 from public.staff_logins where teacher_code = v_code and email = v_email) then
    raise exception 'Could not link the account. Please try again.';
  end if;
  insert into public.activity_log (id, actor, role, action, summary, at_time, teacher_code)
  values (gen_random_uuid()::text, v_code, 'teacher', 'login', v_code || ' linked a Microsoft account (' || v_email || ')',
          to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), v_code);
  return v_code;
end $$;

revoke all on function public.staff_microsoft_me(), public.staff_microsoft_link(text, text) from public, anon;
grant execute on function public.staff_microsoft_me(), public.staff_microsoft_link(text, text) to authenticated;

-- Check: this should show one row with "ready".
select 'ready' as microsoft_sign_in where to_regprocedure('public.staff_microsoft_link(text,text)') is not null;
