// 새 분류기 (2026-12-17). 순서는 에이미가 정함:
//  ① 확실한 사진은 AI 없이 바로 넣음 → DB place_sure (auto-classify 가 먼저 부름)
//  ② 생김새(털 색 등)가 명백히 다른 아이를 빼고, 남은 아이 전부와 비교 → 확실하면 넣고, 애매하면 넘김 (stage 1)
//  ③ 돌아와서 오늘 확실히 넣은 사진(오늘 옷)·최근 확정 사진·대표 사진과 다시 비교 → 확실하면 넣음 (stage 2)
//  ④ 끝까지 모르겠는 사진은 맨 마지막에 가장 그럴듯한 한 아이에게 넣고 '확인 필요'로 표시 (stage 3)
//  한 사진은 한 폴더에만. 직원이 확정한 사진(manual)은 절대 건드리지 않음.
// 호출(내부 작업자 키): POST { photo_id, stage: 1|2|3 }   시험: { photo_id, stage, dry: true, today_ids: [...], before: 'YYYY-MM-DD', model? } → 저장하지 않고 답만
import { createClient } from "jsr:@supabase/supabase-js@2";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("SORT_MODEL") ?? "claude-haiku-5-5";
const URL = Deno.env.get("SUPABASE_URL")!;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const SYSTEM = `You sort photos at a dog daycare: decide WHICH dog on today's attendance list is the MAIN dog of one new photo
(the dog the photo was taken of: biggest, in focus, nearest the centre). Ignore every other dog in the photo.
You get numbered candidate dogs with a few photos each, then the new photo. For each candidate the photos shown are the ones most similar to the new photo.
"(today)" photos were taken today: same clothes, harness and grooming as now. "(before)" photos are from earlier days: clothes may differ.
Work in this order:
1. Look at the new photo: coat colour of head and body, markings, coat type and LENGTH (short clipped, curly, long fluffy, smooth), ears (erect, hanging, hidden), muzzle, build and size, tail, clothes.
2. Rule out every candidate that clearly differs in colour, markings, coat type, coat length, ears or build. This applies to white dogs too: a long straight-haired white dog and a short clipped curly white dog are different dogs.
3. Compare the remaining candidates one by one with their photos: face shape, eye size and spacing, muzzle length, nose colour, tear stains, ear position, head shape, legs and feet, tail. If the clothes match a (today) photo of a dog whose body also fits, that is strong evidence. Different clothes do not rule a dog out.
4. Pick the best one. A candidate marked FAMILY is two sibling dogs under one name: it fits when either sibling is shown.
"sure" = true only when specific points (not just "white, curly, black nose") fit this dog and no remaining candidate fits about as well. If two candidates remain close, or the dog is too blurred or hidden to tell, "sure" = false.
Reply with JSON only:
{"look":"<한국어 40자: 새 사진 주인공의 털 색·털 길이·귀·옷>","best":<number>,"second":<number or null>,"sure":true|false,"why":"<한국어 40자: best를 고른 결정적 근거>"}
Always give "best", even when unsure.`;

const KO: Record<string, string> = { white: "흰색", cream: "크림", apricot: "살구", orange: "주황", brown: "갈색", dark_brown: "진갈색", gray: "회색", black: "검정", black_tan: "검정+황갈", black_white: "검정+흰색", brown_white: "갈색+흰색", orange_white: "주황+흰색", merle: "멀(얼룩)", sable: "세이블",
  curly: "곱슬", wavy: "웨이브", fluffy_straight: "풍성한 직모", smooth_short: "짧고 매끈", wiry: "거친 털", short: "짧음", medium: "중간", long: "긺", erect: "선 귀", drop: "처진 귀", hidden: "털에 묻힌 귀" };

// deno-lint-ignore no-explicit-any
type Any = any;

Deno.serve(async (req) => {
  const admin = createClient(URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  const { photo_id, stage = 1, dry = false, today_ids = null, before = null, model = null } = await req.json().catch(() => ({})) as Any;
  if (!photo_id) return json({ error: "bad request" }, 400);
  const sel = "id, day, thumb_path, crop_path, vec, confidence, status, traits, not_dogs, find_dogs";
  let { data: p } = await admin.from("photos").select(sel).eq("id", photo_id).single() as { data: Any };
  if (!p) return json({ error: "no photo" }, 404);
  if (p.confidence === "manual" && !dry) return json({ unchanged: true, manual: true });

  // 실패하면 바로 다시 대기로 돌려놓아 다음 분에 다시 시도 (넘겨 둔 사진은 4분 뒤 자동으로 다시 시도)
  const release = async () => { if (!dry) await admin.from("photos").update({ status: "pending", claimed_at: null }).eq("id", photo_id).eq("status", "working"); };
  try {
    // 강아지 부분만 잘라 둔 사진이 없으면 먼저 만듦 (여러 마리가 찍힌 사진에서 주인공을 크게 보려고)
    if (p.crop_path === null && !dry) {
      await fetch(`${URL}/functions/v1/crop`, { method: "POST", headers: { "content-type": "application/json", "x-worker-key": k.key }, body: JSON.stringify({ photo_id }) }).then((r) => r.text()).catch(() => {});
      const { data: c } = await admin.from("photos").select("crop_path").eq("id", photo_id).single();
      p.crop_path = c?.crop_path || null;
    }
    // 생김새를 아직 안 읽었으면 먼저 읽음 (아주 적은 비용)
    if (!p.traits) {
      await fetch(`${URL}/functions/v1/traits`, { method: "POST", headers: { "content-type": "application/json", "x-worker-key": k.key }, body: JSON.stringify({ photo_ids: [photo_id] }) }).then((r) => r.text());
    }
    const { data: rk, error: e1 } = await admin.rpc("rank_candidates", { p_photo: photo_id, p_today: today_ids, p_before: before });
    if (e1) throw new Error("rank " + e1.message);
    const rank = (rk ?? []) as { dog_id: string; sim: number; look: number; vetoed: boolean; score: number }[];
    const has = (r: { sim: number }) => r.sim > 0 || !p.vec; // 지문이 없는 사진은 생김새 순서로만
    let pool = rank.filter((r) => !r.vetoed && has(r));
    if (!pool.length) pool = rank.filter(has);
    if (!pool.length) throw new Error("no candidates");
    const top = pool[0].dog_id; // 닮은 정도 + 생김새 계산의 1등
    // 1단계는 1등이 맞는지 확인하는 단계라 12마리만, 2·3단계는 명백히 다른 아이만 빼고 명단 전체를 봄 (정답이 빠지지 않게)
    pool = pool.slice(0, stage === 1 ? 12 : 40);
    const ids = pool.map((r) => r.dog_id);
    const [{ data: dogs }, { data: kids }, { data: im }, { data: tr }, { data: km }] = await Promise.all([
      admin.from("dogs").select("id, name, breed, note, tips, face_ai").in("id", ids),
      admin.from("dogs").select("name, breed, note, parent_id").in("parent_id", ids).eq("active", true),
      admin.rpc("candidate_images", { p_photo: photo_id, p_dogs: ids, p_today: today_ids, p_before: before }),
      admin.from("dog_traits").select("dog_id, attr, val, n").in("dog_id", ids).in("attr", ["head", "body", "coat", "len", "ears"]),
      admin.from("kinder_members").select("dog_id, weight").in("dog_id", ids),
    ]) as { data: Any }[];
    const D = new Map<string, Any>((dogs ?? []).map((d: Any) => [d.id, d]));
    const W = new Map<string, number>((km ?? []).filter((x: Any) => x.weight).map((x: Any) => [x.dog_id, x.weight]));
    const summary = (id: string) => (["head", "body", "coat", "len", "ears"] as const).map((a) => {
      const v = (tr ?? []).filter((t: Any) => t.dog_id === id && t.attr === a).sort((x: Any, y: Any) => y.n - x.n);
      const tot = v.reduce((s: number, t: Any) => s + t.n, 0);
      const top = v.filter((t: Any) => t.n / tot >= 0.25).slice(0, 2).map((t: Any) => KO[t.val] ?? t.val).join("/");
      return top ? `${{ head: "머리", body: "몸", coat: "털", len: "길이", ears: "귀" }[a]} ${top}` : "";
    }).filter(Boolean).join(", ");
    // 사진 장수: 닮은 순위가 높은 아이는 3장, 나머지는 1장 (명단 전체를 보여 주되 비용은 예전과 비슷하게)
    const cand = pool.map((r, i) => {
      const all = (im ?? []).filter((x: Any) => x.dog_id === r.dog_id).sort((a: Any, b: Any) => b.sim - a.sim);
      const td = all.filter((x: Any) => x.is_today), bf = all.filter((x: Any) => !x.is_today);
      const n = stage === 1 ? (i < 4 ? 3 : i < 8 ? 2 : 1) : i < 7 ? 3 : i < 14 ? 2 : 1;
      const t = td.slice(0, stage >= 2 ? Math.max(1, n - 1) : Math.min(1, n));
      return { id: r.dog_id, imgs: [...t, ...bf.slice(0, Math.max(t.length && n === 1 ? 0 : 1, n - t.length))] };
    }).filter((c) => c.imgs.length);
    // 사진을 서버 메모리에 담지 않고, 10분짜리 임시 링크로 AI에게 보여 줌 (예전 분류기는 사진을 담다가 메모리 부족으로 자주 꺼졌음)
    const files = new Map<string, string>();
    const want: Record<string, string[]> = { refs: [], photos: [p.thumb_path, ...(p.crop_path ? [p.crop_path] : [])] };
    for (const c of cand) for (const x of c.imgs) if (!want[x.bucket].includes(x.path)) want[x.bucket].push(x.path);
    await Promise.all(Object.entries(want).filter(([, v]) => v.length).map(async ([b, paths]) => {
      const { data, error } = await admin.storage.from(b).createSignedUrls(paths, 600);
      if (error) throw new Error("sign " + error.message);
      for (const d of data ?? []) if (d.signedUrl && !d.error && d.path) files.set(`${b}|${d.path}`, d.signedUrl);
    }));
    const img = (u: string) => ({ type: "image", source: { type: "url", url: u } });
    const content: Any[] = [{ type: "text", text: `Candidates (${cand.length} dogs on today's list, most similar first):` }];
    cand.forEach((c, i) => {
      const d = D.get(c.id); const ch = (kids ?? []).filter((x: Any) => x.parent_id === c.id);
      content.push({ type: "text", text: `[${i + 1}] ${d?.name}${d?.breed ? ` (${d.breed})` : ""}${W.get(c.id) ? ` ${W.get(c.id)}kg` : ""}` +
        (ch.length > 1 ? ` FAMILY: ${ch.map((x: Any) => `${x.name.split("·").pop()}=${x.breed ?? ""} ${x.note ?? ""}`).join(" / ")}` : `${d?.note ? ` — ${d.note}` : ""}`) +
        `${d?.tips ? ` | 선생님 메모: ${d.tips}` : ""}${summary(c.id) ? ` | 실제 사진: ${summary(c.id)}` : ""}${i < 12 && d?.face_ai ? ` | 얼굴: ${String(d.face_ai).split("구분:")[0].slice(0, 160)}` : ""}` });
      for (const x of c.imgs) { const f = files.get(`${x.bucket}|${x.path}`); if (f) { content.push({ type: "text", text: x.is_today ? "(today)" : "(before)" }); content.push(img(f)); } }
    });
    const close = p.crop_path ? files.get(`photos|${p.crop_path}`) : null, whole = files.get(`photos|${p.thumb_path}`);
    if (!whole) throw new Error("download failed");
    if (close) { content.push({ type: "text", text: "NEW PHOTO — close-up of the main dog:" }); content.push(img(close)); content.push({ type: "text", text: "Same new photo, whole picture:" }); }
    else content.push({ type: "text", text: "NEW PHOTO:" });
    content.push(img(whole));
    content.push({ type: "text", text: "Which candidate is the main dog?" });
    const nImg = content.filter((x) => x.type === "image").length;
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: dry && model ? model : MODEL, max_tokens: 8000, system: SYSTEM, messages: [{ role: "user", content }] }),
    });
    if (res.status === 429 || res.status === 529 || res.status >= 500) { await release(); return json({ error: "busy", retryable: true }, 503); }
    if (!res.ok) throw new Error(`api ${res.status} ${(await res.text()).slice(0, 150)}`);
    const out = await res.json();
    const text: string = (out.content ?? []).map((c: Any) => c.text ?? "").join("");
    let a: Any = {}; try { a = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "{}"); } catch { a = { best: Number(text.match(/"best"\s*:\s*(\d+)/)?.[1]), sure: false }; }
    const at = (n: unknown) => cand[Number(n) - 1]?.id ?? null;
    const ans = at(a.best);
    const best = ans ?? top, aiSure = a.sure === true && !!ans, agree = ans === top;
    const why = `${a.look ?? ""} → ${a.why ?? ""}`.slice(0, 170);
    if (dry) return json({ photo_id, stage, best, second: at(a.second), sure: aiSure, agree, why, cands: cand.length, nImg, in: out.usage?.input_tokens, out: out.usage?.output_tokens, stop: out.stop_reason });

    // 확실 = AI도 확신하고, 닮은 정도 계산도 같은 아이를 1등으로 꼽을 때 (12/17 시험: 1단계 40장 중 34장, 2단계 20장 중 20장 맞음)
    const sure = aiSure && agree, name = D.get(best)?.name ?? "?";
    // 1단계: 확실할 때만 넣음 / 2단계: 둘이 같은 아이면 넣되 AI가 확신 못 하면 '확인 필요' / 3단계: 남은 사진은 가장 그럴듯한 아이에게
    const put = sure || (stage === 2 && agree) || stage >= 3;
    const nm = () => admin.from("photos");
    if (put) {
      const { data: w } = await nm().update({ dog_ids: [best], status: "done", confidence: sure ? "high" : "low", pass2: stage >= 2, stage: 0, offroster: null, claimed_at: null,
        ai_note: `${stage >= 3 && !sure ? "마지막 추리" : stage >= 2 ? "오늘 사진과 비교" : "생김새 비교"}: ${why}`.slice(0, 200) })
        .eq("id", photo_id).in("status", ["pending", "working", "review"]).or("confidence.is.null,confidence.neq.manual").select("id");
      return json({ status: w?.length ? "done" : "unchanged", dog: name, sure });
    }
    await nm().update({ dog_ids: [], status: "review", confidence: "low", pass2: false, stage: stage >= 2 ? 2 : 1, offroster: null, claimed_at: null,
      ai_note: `나중에 다시 봄(후보: ${name}) ${why}`.slice(0, 200) }).eq("id", photo_id).in("status", ["pending", "working", "review"]).or("confidence.is.null,confidence.neq.manual");
    return json({ status: "review", guess: name });
  } catch (e) {
    console.error("sorter", photo_id, String(e));
    await release();
    return json({ error: String(e).slice(0, 200) }, 500);
  }
});
