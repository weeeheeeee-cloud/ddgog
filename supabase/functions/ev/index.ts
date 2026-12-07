// 행사 참석 (보호자 링크 ev.html?k=행사열쇠)
//  action "get"  { k }                                        → { event: { title, day, note, open } }
//  action "find" { k, phone }                                 → { dogs: [이름], prev: 이미 한 응답 | null }
//                 보호자 번호로 우리 아이 이름만 찾아 줌 (유치원 명단·픽드랍·호텔링 고객) (명단은 보여주지 않음). 못 찾아도 이름을 직접 쓰면 됨
//  action "save" { k, phone, dog_names, attend, people, memo } → { ok }  같은 번호로 다시 내면 고쳐짐

import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const phonesIn = (s: string) => [...s.matchAll(/01[016789][-\s.]?\d{3,4}[-\s.]?\d{4}/g)].map((m) => m[0].replace(/\D/g, ""));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad request" }, 400); }

  try {
    const { data: ev } = await admin.from("events").select("id, title, day, note, open").eq("token", String(body.k ?? "")).maybeSingle();
    if (!ev) return json({ error: "링크가 맞지 않아요. 댕겨올개에서 받은 링크로 열어 주세요." }, 404);
    const closed = !ev.open || ev.day < kstToday();

    if (body.action === "get") return json({ event: { title: ev.title, day: ev.day, note: ev.note, open: !closed } });

    const num = digits(body.phone);
    if (!/^01\d{8,9}$/.test(num)) return json({ error: "전화번호를 정확히 입력해 주세요. (예: 010-1234-5678)" }, 400);

    if (body.action === "find") {
      const [{ data: pd }, { data: km }, { data: hc }, { data: prev }] = await Promise.all([
        admin.from("pd_dogs").select("name, phone, note").eq("active", true),
        admin.from("kinder_members").select("name, phone, owners, active").eq("active", true),
        admin.from("hotel_customers").select("phone, hotel_pets(name)"),
        admin.from("event_rsvps").select("dog_names, attend, people, memo").eq("event_id", ev.id).eq("phone", num).maybeSingle(),
      ]);
      const names = new Set<string>();
      for (const d of pd ?? []) if (phonesIn(`${d.phone ?? ""} ${d.note ?? ""}`).includes(num)) names.add(String(d.name).trim());
      for (const m of km ?? []) {
        const ps = [m.phone, ...((m.owners ?? []) as { phone?: string }[]).map((o) => o?.phone)].map(digits);
        if (ps.includes(num)) names.add(String(m.name).trim());
      }
      for (const c of hc ?? []) if (phonesIn(String(c.phone ?? "")).includes(num) || digits(c.phone) === num)
        for (const p of (c.hotel_pets ?? []) as { name?: string }[]) if (p?.name) names.add(String(p.name).trim());
      // 이름 정리: 괄호 설명 빼고, 같은 이름은 하나로
      const clean = [...new Set([...names].map((n) => n.replace(/\(.*?\)/g, "").trim()).filter(Boolean))];
      return json({ dogs: clean, prev: prev ?? null, open: !closed });
    }

    if (body.action === "save") {
      if (closed) return json({ error: "응답이 마감되었어요. 댕겨올개에 직접 연락해 주세요." }, 400);
      const dogNames = String(body.dog_names ?? "").trim().slice(0, 100);
      if (!dogNames) return json({ error: "강아지 이름을 적어 주세요." }, 400);
      const attend = body.attend === true;
      const people = attend ? Math.max(1, Math.min(20, Math.round(Number(body.people) || 1))) : 0;
      const memo = String(body.memo ?? "").trim().slice(0, 300) || null;
      const { error } = await admin.from("event_rsvps").upsert(
        { event_id: ev.id, phone: num, dog_names: dogNames, attend, people, memo, updated_at: new Date().toISOString() },
        { onConflict: "event_id,phone" },
      );
      if (error) return json({ error: "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요." }, 500);
      return json({ ok: true, attend, people });
    }
  } catch (e) {
    console.error(e);
    return json({ error: "잠시 문제가 생겼어요. 다시 시도해 주세요." }, 500);
  }
  return json({ error: "unknown action" }, 400);
});
