-- 연속 촬영으로 넣기는 피트니스 사진만 (AI가 분류할 때 피트니스 기구 위 사진이면 photos.fitness = true)
-- 실제 함수 본문은 Supabase 마이그레이션 burst_fitness_only / burst_fitness_anchor 참고
alter table public.photos add column if not exists fitness boolean not null default false;
