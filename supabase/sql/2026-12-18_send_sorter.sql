-- 비교할 사진을 한 장씩 따로 sorter 로 보냄 (sort-run 이 부름). 서버 작업자만 실행 가능
create or replace function public.send_sorter(p_photo uuid, p_stage int)
returns void language plpgsql security definer set search_path to 'public' as $$
declare k text;
begin
  select key into k from internal_keys where name = 'worker';
  perform net.http_post(
    url := 'https://urvtilhpvzcczcxedeim.supabase.co/functions/v1/sorter',
    headers := jsonb_build_object('content-type', 'application/json', 'x-worker-key', k),
    body := jsonb_build_object('photo_id', p_photo, 'stage', p_stage), timeout_milliseconds := 150000);
end $$;
revoke all on function public.send_sorter(uuid, int) from public, anon, authenticated;
grant execute on function public.send_sorter(uuid, int) to service_role;
