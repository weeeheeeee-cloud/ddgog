// 픽드랍 신청 (보호자 링크 pd.html?k=열쇠 + 직원 화면)
//  action "get"   { token }                                → { dog, today, weeks: [{ start, days, memo, fixed? }] }  (이번 주·다음 주, 고정 요일 아이는 신청 없어도 고정 요일로)
//  action "save"  { token | dog_id(직원 로그인), week_start, days: [1..7], memo, day_mode?: { "1": "p"|"d" } } → { ok, days, day_mode }
//  day_mode: 요일별 픽업만(p) / 드랍만(d), 없으면 픽업·드랍 둘 다
//  action "vapid" {}                                       → { key }  폰 알림 공개 열쇠
//  action "test"  {} (직원 로그인)                          → 내 폰들로 시험 알림
//  action "board" { title, day } (직원 로그인)              → 보드에 새 할 일: 다른 선생님들 폰으로 알림
//  action "group" {} (직원 로그인)                          → { key }  모든 보호자에게 보내는 단체 링크 열쇠
//  action "find"  { g, phone }                             → { dogs: [{ name, token }] }  단체 링크: 보호자 전화번호로 우리 아이 찾기 (명단은 보여주지 않음)
// 주가 시작된 뒤(그 주 월요일 0시 이후)에 바뀐 요일·메모는 표시해 두고, 선생님들 폰으로 알림을 보냄

import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const DOW = ["", "월", "화", "수", "목", "금", "토", "일"];
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const mondayOf = (d: string) => { const w = new Date(d + "T00:00:00Z").getUTCDay(); return addDays(d, -((w + 6) % 7)); };
const weekStartMs = (w: string) => Date.parse(w + "T00:00:00+09:00");
// 이 시각 이후에 바뀐 요일·메모를 초록색(중간 변경)으로 표시. 기본은 그 주 월요일 0시
// 예외: 12/6(일)은 보호자 안내를 늦게 보내서, 12/7 주는 12/6 오후 9시부터 초록색
const CHANGE_FROM: Record<string, string> = { "2026-12-07": "2026-12-06T21:00:00+09:00" };
const changeFromMs = (w: string) => (CHANGE_FROM[w] ? Date.parse(CHANGE_FROM[w]) : weekStartMs(w));
const SITE = "https://weeeheeeee-cloud.github.io/ddgog/";

type Admin = ReturnType<typeof createClient>;

async function vapidKeys(admin: Admin) {
  const read = async () => {
    const { data } = await admin.from("server_secrets").select("name, value").in("name", ["vapid_public", "vapid_private"]);
    const m = new Map((data ?? []).map((x: { name: string; value: string }) => [x.name, x.value]));
    return m.get("vapid_public") && m.get("vapid_private") ? { pub: m.get("vapid_public")!, priv: m.get("vapid_private")! } : null;
  };
  let k = await read();
  if (k) return k;
  const g = webpush.generateVAPIDKeys();
  await admin.from("server_secrets").upsert([{ name: "vapid_public", value: g.publicKey }, { name: "vapid_private", value: g.privateKey }], { onConflict: "name", ignoreDuplicates: true });
  k = await read();
  return k!;
}

async function groupKey(admin: Admin) {
  const { data } = await admin.from("server_secrets").select("value").eq("name", "pd_group_key").maybeSingle();
  if (data?.value) return data.value as string;
  const key = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  await admin.from("server_secrets").upsert({ name: "pd_group_key", value: key }, { onConflict: "name", ignoreDuplicates: true });
  const { data: again } = await admin.from("server_secrets").select("value").eq("name", "pd_group_key").maybeSingle();
  return again!.value as string;
}

async function pushAll(admin: Admin, payload: Record<string, unknown>, opts: { onlyUser?: string; exceptUser?: string } = {}) {
  let q = admin.from("push_subs").select("endpoint, user_id, p256dh, auth");
  if (opts.onlyUser) q = q.eq("user_id", opts.onlyUser);
  const { data: subs } = await q;
  const list = (subs ?? []).filter((s: { user_id: string }) => !opts.exceptUser || s.user_id !== opts.exceptUser);
  if (!list.length) return 0;
  const k = await vapidKeys(admin);
  webpush.setVapidDetails(SITE, k.pub, k.priv);
  let sent = 0;
  await Promise.all(list.map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 86400, urgency: "high" });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from("push_subs").delete().eq("endpoint", s.endpoint); // 알림을 끈 기기
      else console.error("push", code, String(e));
    }
  }));
  return sent;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad request" }, 400); }
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // 직원 로그인 확인 (보호자는 열쇠로)
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  let staff: { id: string } | null = null;
  if (jwt && jwt.split(".").length === 3) {
    const { data } = await admin.auth.getUser(jwt);
    staff = data?.user ? { id: data.user.id } : null;
  }

  try {
    if (body.action === "vapid") return json({ key: (await vapidKeys(admin)).pub });

    if (body.action === "test") {
      if (!staff) return json({ error: "로그인이 필요해요" }, 401);
      const n = await pushAll(admin, { title: "🔔 알림이 켜졌어요", body: "보드에 새 할 일이 올라오거나 픽드랍이 바뀌면 이렇게 알려 드릴게요.", url: SITE, tag: "pd-test" }, { onlyUser: staff.id });
      return json({ ok: true, sent: n });
    }

    // ---- 보드에 새 할 일 → 올린 사람 빼고 모든 선생님 폰으로
    if (body.action === "board") {
      if (!staff) return json({ error: "로그인이 필요해요" }, 401);
      const title = String(body.title ?? "").trim().slice(0, 120);
      if (!title) return json({ error: "내용이 없어요" }, 400);
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day ?? "")) ? String(body.day) : kstToday();
      const { data: who } = await admin.from("staff_roles").select("name").eq("user_id", staff.id).maybeSingle();
      const DW = ["일", "월", "화", "수", "목", "금", "토"];
      const when = day === kstToday() ? "오늘" : `${+day.slice(5, 7)}/${+day.slice(8)}(${DW[new Date(day + "T00:00:00Z").getUTCDay()]})`;
      const n = await pushAll(admin, {
        title: `📋 ${when} 할 일 추가${who?.name ? ` · ${who.name}` : ""}`,
        body: title, url: SITE + "#board", tag: `board-${Date.now()}`,
      }, { exceptUser: staff.id });
      return json({ ok: true, sent: n });
    }

    // ---- 단체 링크 (모두에게 같은 링크 → 보호자 전화번호로 우리 아이만 찾음)
    if (body.action === "group") {
      if (!staff) return json({ error: "로그인이 필요해요" }, 401);
      return json({ key: await groupKey(admin) });
    }
    if (body.action === "find") {
      if (!body.g || String(body.g) !== await groupKey(admin)) return json({ error: "링크가 맞지 않아요. 댕겨올개에서 받은 최신 링크로 열어 주세요." }, 403);
      const num = String(body.phone ?? "").replace(/\D/g, "");
      if (!/^01\d{8,9}$/.test(num)) return json({ error: "전화번호를 정확히 입력해 주세요. (예: 010-1234-5678)" }, 400);
      const { data } = await admin.from("pd_dogs").select("name, token, phone, note").eq("active", true).eq("dormant", false);
      const hits = (data ?? []).filter((d: { phone: string | null; note: string | null }) =>
        [...String(`${d.phone ?? ""} ${d.note ?? ""}`).matchAll(/01[016789][-\s.]?\d{3,4}[-\s.]?\d{4}/g)].some((m) => m[0].replace(/\D/g, "") === num));
      if (!hits.length) return json({ error: "등록된 번호가 아니에요. 댕겨올개에 등록한 보호자 번호로 입력해 주시거나, 댕겨올개에 문의해 주세요." }, 404);
      return json({ dogs: hits.map((d: { name: string; token: string }) => ({ name: d.name, token: d.token })) });
    }

    // 어떤 아이인지
    let dog: { id: string; name: string; active: boolean; dormant?: boolean; fixed_days: number[] | null } | null = null;
    const token = String(body.token ?? "");
    if (token) {
      const { data } = await admin.from("pd_dogs").select("id, name, active, dormant, fixed_days").eq("token", token).maybeSingle();
      dog = data;
      if (dog?.active && dog.dormant) return json({ error: "지금은 쉬는 중으로 되어 있어요. 다시 다니시려면 댕겨올개에 말씀해 주세요." }, 403);
      if (!dog?.active) return json({ error: "링크가 맞지 않아요. 댕겨올개에 새 링크를 요청해 주세요." }, 403);
    } else if (staff && body.dog_id) {
      const { data } = await admin.from("pd_dogs").select("id, name, active, fixed_days").eq("id", String(body.dog_id)).maybeSingle();
      dog = data;
    }
    if (!dog) return json({ error: "링크가 맞지 않아요. 댕겨올개에 새 링크를 요청해 주세요." }, 403);

    const today = kstToday();
    const thisWeek = mondayOf(today);
    const weeks = [thisWeek, addDays(thisWeek, 7)];
    // 고정 요일: 신청서가 없는 주(이번 주부터)는 고정 요일로 확정된 것으로 봄
    const fixed = [...new Set((dog.fixed_days ?? []).map(Number))].sort((a, b) => a - b);
    const fixedFor = (w: string) => fixed.length > 0 && w >= thisWeek;

    if (body.action === "get") {
      const { data } = await admin.from("pd_requests").select("week_start, days, memo, day_mode, updated_at").eq("dog_id", dog.id).in("week_start", weeks);
      const byW = new Map((data ?? []).map((r: { week_start: string }) => [r.week_start, r]));
      return json({
        dog: { name: dog.name },
        today,
        weeks: weeks.map((w) => {
          const r = byW.get(w) as { days: number[]; memo: string | null; day_mode: Record<string, string> | null; updated_at: string } | undefined;
          if (!r && fixedFor(w)) return { start: w, saved: true, fixed: true, days: fixed, memo: "", day_mode: {}, updated_at: null };
          return { start: w, saved: !!r, days: r?.days ?? [], memo: r?.memo ?? "", day_mode: r?.day_mode ?? {}, updated_at: r?.updated_at ?? null };
        }),
      });
    }

    if (body.action === "save") {
      const w = String(body.week_start ?? "");
      if (!(staff ? /^\d{4}-\d{2}-\d{2}$/.test(w) && mondayOf(w) === w : weeks.includes(w))) return json({ error: "고를 수 없는 주예요. 화면을 새로 열어 주세요." }, 400);
      const memo = String(body.memo ?? "").trim().slice(0, 300) || null;
      let days = [...new Set((Array.isArray(body.days) ? body.days : []).map(Number).filter((d) => d >= 1 && d <= 7))];

      const { data: old } = await admin.from("pd_requests").select("*").eq("dog_id", dog.id).eq("week_start", w).maybeSingle();
      const oldDays = new Set<number>((old ? old.days : fixedFor(w) ? fixed : []) as number[]);
      // 보호자는 지난 요일을 바꿀 수 없음 (오늘은 바꿀 수 있음)
      if (!staff) {
        const past = (d: number) => addDays(w, d - 1) < today;
        days = [...days.filter((d) => !past(d)), ...[...oldDays].filter((d) => past(d))];
      }
      days = [...new Set(days)].sort((a, b) => a - b);
      // 요일별 픽업만/드랍만 (보호자는 지난 요일 것은 못 바꿈)
      const oldMode: Record<string, string> = { ...(old?.day_mode ?? {}) };
      const inMode = (body.day_mode && typeof body.day_mode === "object") ? body.day_mode as Record<string, unknown> : null;
      const dayMode: Record<string, string> = {};
      for (const d of days) {
        const pastD = !staff && addDays(w, d - 1) < today;
        const v = pastD || !inMode ? oldMode[d] : inMode[d];
        if (v === "p" || v === "d") dayMode[d] = v;
      }
      const MODE: Record<string, string> = { p: "픽업만", d: "드랍만" };
      const modeChanged = days.filter((d) => oldDays.has(d) && (oldMode[d] ?? "") !== (dayMode[d] ?? ""));
      const now = new Date().toISOString();
      const added = days.filter((d) => !oldDays.has(d));
      const removed = [...oldDays].filter((d) => !days.includes(d)).sort((a, b) => a - b);
      const memoChanged = (old?.memo ?? "") !== (memo ?? "");
      const mid = Date.now() >= changeFromMs(w); // 주가 이미 시작됨(또는 예외 시각 이후) → 중간 변경

      const dayAdded: Record<string, string> = { ...(old?.day_added ?? {}) };
      const dayRemoved: Record<string, string> = { ...(old?.day_removed ?? {}) };
      if (mid) {
        for (const d of added) { dayAdded[d] = now; delete dayRemoved[d]; }
        for (const d of removed) { if (dayAdded[d]) delete dayAdded[d]; else dayRemoved[d] = now; }
      }
      const row = {
        dog_id: dog.id, week_start: w, days, memo, day_mode: dayMode,
        day_added: dayAdded, day_removed: dayRemoved,
        memo_changed_at: mid && memoChanged ? now : (old?.memo_changed_at ?? null),
        by_staff: !!staff,
        updated_at: now,
        ...(old ? {} : { first_at: now }),
      };
      const { error } = await admin.from("pd_requests").upsert(row, { onConflict: "dog_id,week_start" });
      if (error) throw error;

      if (mid && (added.length || removed.length || memoChanged || modeChanged.length)) {
        await admin.from("pd_log").insert({ dog_id: dog.id, week_start: w, added, removed, memo_changed: memoChanged, by_staff: !!staff });
        const parts = [
          added.length ? `${added.map((d) => DOW[d] + (dayMode[d] ? `(${MODE[dayMode[d]]})` : "")).join("·")} 추가` : "",
          modeChanged.length ? modeChanged.map((d) => `${DOW[d]} ${dayMode[d] ? MODE[dayMode[d]] : "픽업·드랍 둘 다"}로`).join(" · ") : "",
          removed.length ? `${removed.map((d) => DOW[d]).join("·")} 취소` : "",
          memoChanged ? (memo ? `메모: ${memo.slice(0, 60)}` : "메모 지움") : "",
        ].filter(Boolean);
        const whenLabel = w === thisWeek ? "이번 주" : `${+w.slice(5, 7)}/${+w.slice(8, 10)} 주`;
        await pushAll(admin, {
          title: `🚗 픽드랍 변경 · ${dog.name}`,
          body: `${whenLabel} ${parts.join(" · ")}${staff ? " (직원이 수정)" : ""}`,
          url: SITE + "#pickup",
          tag: `pd-${dog.id}-${w}`,
        }, { exceptUser: staff?.id });
      }
      return json({ ok: true, days, memo, day_mode: dayMode });
    }
  } catch (e) {
    console.error(e);
    return json({ error: "저장하지 못했어요. 잠시 후 다시 해 주세요." }, 500);
  }
  return json({ error: "unknown action" }, 400);
});
