// 새 분류 작업자 (2026-12-17, 에이미가 정한 순서). kick_auto_classify 가 1분마다 부름. 명단이 확정된 날만 동작
//  ① 확실한 사진은 AI 없이 바로 넣기  ② 생김새가 명백히 다른 아이를 빼고 비교해서 확실한 것만 넣기
//  ③ 나머지는 넘겼다가, 오늘 사진이 쌓인 뒤 오늘 옷·최근 사진·대표 사진과 다시 비교  ④ 끝까지 모르는 사진은 맨 마지막에 추리해서 넣기
//  되돌리기: app_settings 'sorter' 를 {"on": false} 로 바꾸면 예전 방식(auto-classify)으로 돌아감
import { createClient } from "jsr:@supabase/supabase-js@2";
const URL = Deno.env.get("SUPABASE_URL")!;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

Deno.serve(async (req) => {
  const admin = createClient(URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  const day = kstToday(), started = Date.now();
  const { count: roll } = await admin.from("assignments").select("dog_id", { count: "exact", head: true }).eq("day", day);
  if (!roll) return json({ day, roll: 0 });
  const stat = { free: 0, s1: 0, s2: 0, s3: 0, old: 0, fail: 0 };
  const call = async (fn: string, body: unknown) => {
    for (let t = 0; t < 2; t++) {
      const r = await fetch(`${URL}/functions/v1/${fn}`, { method: "POST", headers: { "content-type": "application/json", "x-worker-key": k.key }, body: JSON.stringify(body) });
      await r.text();
      if (r.ok) return true;
      await new Promise((x) => setTimeout(x, 2500));
    }
    return false;
  };
  const sure = async (id: string) => { const { data, error } = await admin.rpc("place_sure", { p_photo: id }); if (error) console.error("place_sure", error.message); return !!data; };
  // 비교는 DB 를 거쳐 한 장씩 따로 보냄(send_sorter). 여기서 바로 여러 번 부르면 '한 번에 부를 수 있는 횟수' 제한에 걸려 멈췄음 (12/18)
  const MAX = 12; // 동시에 비교하는 사진 수
  const nap = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const send = async (id: string, stage: number) => { const { error } = await admin.rpc("send_sorter", { p_photo: id, p_stage: stage }); if (error) throw new Error("send " + error.message); };
  const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const count = async (st: string[]) => { const { count: c, error } = await admin.from("photos").select("id", { count: "exact", head: true }).eq("day", day).in("status", st); if (error) throw new Error("count " + error.message); return c ?? 0; };
  // ---- ①② 새로 올라온 사진
  while (Date.now() - started < 50_000) {
    const free = MAX - await count(["working"]);
    if (free <= 0) { await nap(2500); continue; }
    const { data: batch } = await admin.rpc("claim_pending", { p_day: day, p_n: Math.min(6, free) });
    if (!batch?.length) break;
    const { data: info } = await admin.from("photos").select("id, find_dogs, practice").in("id", batch.map((x: { id: string }) => x.id));
    await Promise.all((info ?? []).map(async (x) => {
      try {
        if (x.practice || (x.find_dogs ?? []).length) { if (await call("classify", { photo_id: x.id })) { stat.old++; return; } }
        else {
          if (await sure(x.id)) { stat.free++; return; }
          await send(x.id, 1); stat.s1++; return;
        }
      } catch (e) { console.error("s1", x.id, String(e)); }
      stat.fail++;
      await admin.from("photos").update({ status: "pending", claimed_at: null }).eq("id", x.id).eq("status", "working");
    }));
  }
  // ---- ③④ 넘겨 둔 사진: 새 사진이 다 처리되고 3분 동안 더 올라오지 않으면 시작 (계속 올라오는 날에는 20분 지난 사진부터)
  const { data: lastUp } = await admin.from("photos").select("created_at").eq("day", day).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const quiet = !(await count(["pending", "working"])) && !!lastUp && lastUp.created_at < ago(3);
  const skipped = () => admin.from("photos").select("id", { count: "exact", head: true }).eq("day", day).eq("practice", false).eq("status", "review").eq("pass2", false).or("confidence.is.null,confidence.neq.manual");
  const later = async (stage: 2 | 3, before: string) => {
    while (Date.now() - started < 60_000) {
      const { count: busy, error: e1 } = await skipped().gt("claimed_at", ago(4));
      if (e1) throw new Error("busy " + e1.message);
      const free = MAX - (busy ?? 0);
      if (free <= 0) { await nap(2500); continue; }
      let qy = admin.from("photos").select("id").eq("day", day).eq("practice", false).eq("status", "review").eq("pass2", false)
        .or("confidence.is.null,confidence.neq.manual").lt("created_at", before).or(`claimed_at.is.null,claimed_at.lt.${ago(4)}`);
      qy = stage === 2 ? qy.lt("stage", 2) : qy.eq("stage", 2);
      const { data: list } = await qy.order("taken_at", { ascending: true, nullsFirst: false }).limit(Math.min(6, free));
      if (!list?.length) return;
      await Promise.all(list.map(async ({ id }) => {
        try {
          const { data: mine } = await admin.from("photos").update({ claimed_at: new Date().toISOString() }).eq("id", id).eq("status", "review").eq("pass2", false)
            .or(`claimed_at.is.null,claimed_at.lt.${ago(4)}`).select("id");
          if (!mine?.length) return;
          if (await sure(id)) { stat.free++; return; } // 그 사이 오늘 확정 사진이 쌓여 확실해졌으면 AI 없이
          await send(id, stage); stage === 2 ? stat.s2++ : stat.s3++;
        } catch (e) { stat.fail++; console.error("later", id, String(e)); }
      }));
    }
  };
  await later(2, quiet ? new Date().toISOString() : ago(20));
  // 마지막 추리는 다른 사진이 모두 자리를 잡은 뒤에만 (계속 올라오는 날에는 40분 지난 사진부터)
  const cut3 = quiet ? new Date().toISOString() : ago(40);
  const { count: left2, error: e2 } = await skipped().lt("stage", 2).lt("created_at", cut3);
  if (!e2 && !left2) await later(3, cut3);
  return json({ day, ...stat });
});
