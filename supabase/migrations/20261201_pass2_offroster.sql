-- 사진 분류 2단계: 1차는 확실한 것만, 보류한 사진은 2차(연속 촬영·오늘 분류된 사진·명단·DB 기준)로 자동 재분류
-- 2차에서도 못 찾으면 명단 밖 아이인지 확인해서 offroster 에 남김 ('명단에 없는 아이' 칸)
alter table public.photos add column if not exists pass2 boolean not null default false;
alter table public.photos add column if not exists offroster uuid references public.dogs(id) on delete set null;
create index if not exists photos_day_status_idx2 on public.photos(day, status) where not pass2;
-- offroster_check(): 닮은 명단 밖 아이 id 를 offroster 에, '연속 촬영' 사진은 건드리지 않음
-- kick_auto_classify(): 명단 있는 날, 대기 사진이 없고 2차 대상이 있으면 작업자 1개 깨움
-- (실제 함수 본문은 Supabase 에 적용된 마이그레이션 pass2_offroster 참고)

-- burst_fill(p_day): 연속 촬영으로 넣을 사진을 생김새(지문 0.80 이상 + 그 아이가 명단 중 가장 닮은 쪽)로 확인해서 찾음
--  (Supabase 마이그레이션 burst_fill 참고)
