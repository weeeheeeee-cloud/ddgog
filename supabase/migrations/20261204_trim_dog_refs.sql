-- 대표 사진은 아이당 최대 20장. 넘으면 덜 중요한 사진부터 ref_trash 로 옮김 (되돌릴 수 있게 기록만 남기고 파일은 그대로)
-- 빼는 순서: ① 여러 마리·강아지 없는 사진 ② 가장 최근 미용(-groom-) 이전의 옛 모습 사진 ③ 산책·피트니스 등 얼굴 아닌 사진 ④ 오래된 사진
create or replace function public.trim_dog_refs(p_dog uuid, p_keep text default null, p_max int default 20)
returns int language plpgsql security definer set search_path = public as $$
declare last_groom timestamptz; n int; removed int := 0;
begin
  if auth.role() <> 'authenticated' and current_user not in ('postgres', 'service_role') then raise exception 'forbidden'; end if;
  select max(created_at) into last_groom from dog_refs where dog_id = p_dog and path like '%-groom-%';
  select count(*) into n from dog_refs where dog_id = p_dog;
  if n <= p_max then return 0; end if;
  with victims as (
    select id, dog_id, path from dog_refs
    where dog_id = p_dog and path is distinct from p_keep
    order by (coalesce(dog_count, 1) <> 1) desc, (last_groom is not null and created_at < last_groom) desc,
      (path like '%-face.jpg' or path like '%-groom-%') asc, created_at asc
    limit n - p_max
  ), moved as (
    insert into ref_trash (id, dog_id, path, reason) select id, dog_id, path, '20장 초과 (미용 사진 등록)' from victims
    on conflict (id) do nothing returning id
  )
  delete from dog_refs where id in (select id from victims);
  get diagnostics removed = row_count;
  return removed;
end $$;
revoke all on function public.trim_dog_refs(uuid, text, int) from public, anon;
grant execute on function public.trim_dog_refs(uuid, text, int) to authenticated;
