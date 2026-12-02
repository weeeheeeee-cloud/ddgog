// 몽타주 학습: 그날 직원이 확인한 사진 + DB 대표 사진으로, 강아지를 본 적 없는 사람도 떠올릴 수 있을 만큼 자세히 묘사
//  흰 아이는 닮은 흰 아이(직원이 헷갈려 고친 아이 먼저, 그다음 지문이 닮은 아이)와 나란히 보여 주고 '미묘한 차이'를 적게 함
//  결과: dogs.features(몽타주 + 부위별), dogs.face_ai(흰 아이 얼굴형), dogs.tips_ai(닮은 아이와 구분점) → 분류할 때 그대로 씀
// 호출: 내부 작업자 키로 POST { day, ids?: string[], redo?: true }  (약 130초 동안 처리, 남으면 다시 부르면 이어서)
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("MONTAGE_MODEL") ?? "claude-sonnet-5-5";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const COLOR = /(흰|화이트|순백|백색|아이보리|갈색|검|블랙|붉|황갈|살구|적갈|레드|초코|초콜|회색|회갈|은회|탄|크림|트라이|삼색|블루|골드|베이지|주황|애프리콧|세이블|흑백|밤색)/;
const OTHER = /(갈색|검|블랙|붉|황갈|살구|적갈|레드|초코|초콜|회색|회갈|은회|탄|트라이|삼색|블루|골드|베이지|주황|애프리콧|세이블|흑백|밤색|투톤|무늬|얼룩|파이드)/;
const WHITE = /(흰|화이트|순백|백색|아이보리)/;
function isWhiteDog(d: { note?: string | null; breed?: string | null; tips_ai?: string | null }) {
  const parts = String(d.note ?? "").split(/[,·]/).map((x) => x.trim()).filter(Boolean);
  const c = parts.find((x) => COLOR.test(x))?.split("+")[0];
  if (c) return WHITE.test(c) && !OTHER.test(c);
  if (/(비숑|말티즈|말티푸|꼬똥|코똥|꼬숑)/.test(d.breed ?? "")) return true;
  return WHITE.test(String(d.tips_ai ?? "").slice(0, 40));
}

const SYSTEM = `You are a police sketch artist for dogs at a Korean dog daycare. Write a "montage" description of ONE dog
so vivid and precise that a person (or vision model) who has NEVER seen this dog could picture it and pick it out of a room
full of similar dogs — even from a partial view (only the top of the head, the back, the rear, the legs).
You get: photos of the TARGET dog (photos marked TODAY were confirmed by staff today and show today's grooming;
OLDER ones are from its album). For many dogs you also get LOOK-ALIKE dogs that staff confuse with it.
Rules:
- Describe only what you SEE. Never rely on clothes, harnesses, collars or hair clips (they change daily).
- Be concrete and comparative, not generic: instead of "round head" say "head fluff is a near-perfect ball, about 1.5x the width of
  the body seen from above; the face sits small in the middle like a button". Give proportions (muzzle length vs skull,
  leg length vs body depth, tail length vs back), shapes (circle/oval/triangle/square), positions (high/low, close/wide), shades.
- WHITE / cream dogs: colour is useless between them. Focus on FACE STRUCTURE (muzzle length & width, stop, forehead dome,
  eye size/shape/spacing/height, how much eye shows through hair, face outline, cheek fullness, beard/chin), nose colour & size,
  tear-stain shade and exact shape, ear set and length vs face, head-fluff volume vs body, coat texture (tight curl / loose wave /
  straight silky / cottony), grooming cut, leg thickness, paw shape, tail plume and carriage, body size and build.
- With look-alikes: state exactly what DIFFERS between the target and EACH look-alike (by name), in features visible from the
  front AND from behind/above. Ignore differences in clothes.
Write Korean. Reply JSON only:
{"montage":"<몽타주 문단, 250~400자: 처음 보는 사람이 머릿속에 그릴 수 있게. 전체 인상 → 머리·얼굴 → 몸 → 다리·꼬리 → 털>",
 "parts":"얼굴: …\\n정수리·머리통(위에서): …\\n뒤통수·귀: …\\n등·몸통: …\\n꼬리·엉덩이: …\\n다리·발: …\\n체형·크기: …\\n털·미용: …",
 "face":"<흰·크림 아이일 때만: 얼굴형 200자 이내 — 윤곽, 주둥이, 이마·스톱, 눈, 볼·턱, 귀 위치. 아니면 빈 문자열>",
 "diff":"<닮은 아이와 구분점, 이름별로, 200자 이내. 닮은 아이가 없으면 이 아이만의 가장 뚜렷한 특징 3가지>"}`;

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  let day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  let ids: string[] | null = null;
  let redo = false;
  try { const b = await req.json(); if (b.day) day = String(b.day); ids = Array.isArray(b.ids) ? b.ids : null; redo = b.redo === true; } catch { /* 기본값 */ }
  const tag = `[몽타주 ${day}]`;

  const { data: asg } = await admin.from("assignments").select("dog_id").eq("day", day);
  const roll = (asg ?? []).map((a) => a.dog_id);
  const { data: all } = await admin.from("dogs").select("id, name, breed, note, tips_ai, face_ai, features, dog_refs(path, created_at)").eq("active", true).eq("auto", false);
  const whites = (all ?? []).filter((d) => isWhiteDog(d) && (d.dog_refs ?? []).length);
  const whiteIds = whites.map((d) => d.id);
  // 그날 직원이 확인한 한 마리 사진
  const { data: tp } = await admin.from("photos").select("thumb_path, dog_ids").eq("day", day).eq("status", "done").eq("confidence", "manual").limit(3000);
  const todayOf = new Map<string, string[]>();
  for (const p of tp ?? []) if ((p.dog_ids ?? []).length === 1) { const d = p.dog_ids[0]; if (!todayOf.has(d)) todayOf.set(d, []); todayOf.get(d)!.push(p.thumb_path); }

  const target = (all ?? []).filter((d) => (ids ? ids.includes(d.id) : roll.includes(d.id)) && (redo || !String(d.features ?? "").startsWith(tag)))
    .filter((d) => todayOf.has(d.id) || (d.dog_refs ?? []).length)
    .sort((a, b) => Number(isWhiteDog(b)) - Number(isWhiteDog(a))); // 흰 아이 먼저
  const started = Date.now();
  const cache = new Map<string, string>();
  const img = async (bucket: string, path: string) => {
    const key = bucket + ":" + path;
    if (cache.has(key)) return cache.get(key)!;
    const { data } = await admin.storage.from(bucket).download(path);
    if (!data) return null;
    const b = encodeBase64(new Uint8Array(await data.arrayBuffer()));
    cache.set(key, b);
    return b;
  };
  const spread = <T>(a: T[], n: number) => a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor((i * a.length) / n)]);
  const recentRefs = (d: { dog_refs?: { path: string; created_at: string }[] }, n: number) =>
    spread([...(d.dog_refs ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => r.path), n);
  let done = 0, failed = 0, i = 0;
  const results: { name: string; white: boolean; montage: string; diff: string }[] = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < target.length && Date.now() - started < 125_000) {
      const d = target[i++];
      try {
        const white = isWhiteDog(d);
        const content: unknown[] = [{ type: "text", text: `TARGET: ${d.name}${d.breed ? ` (${d.breed})` : ""}${d.note ? ` — ${d.note}` : ""}` }];
        const tps = spread(todayOf.get(d.id) ?? [], 6);
        for (const p of tps) { const b = await img("photos", p); if (b) { content.push({ type: "text", text: "TODAY:" }); content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b } }); } }
        for (const p of recentRefs(d, tps.length >= 4 ? 3 : 6)) { const b = await img("refs", p); if (b) { content.push({ type: "text", text: "OLDER:" }); content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b } }); } }
        // 닮은 아이: 흰 아이는 흰 아이 중에서 (직원이 헷갈려 고친 아이 먼저), 유색은 고친 기록이 있는 아이만
        const { data: les } = await admin.from("lessons").select("wrong_dog, right_dog").or(`wrong_dog.eq.${d.id},right_dog.eq.${d.id}`).limit(300);
        const cnt = new Map<string, number>();
        for (const l of les ?? []) { const o = l.wrong_dog === d.id ? l.right_dog : l.wrong_dog; if (o && o !== d.id) cnt.set(o, (cnt.get(o) ?? 0) + 1); }
        let lookIds = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).filter((id) => !white || whiteIds.includes(id));
        if (white) {
          const { data: la } = await admin.rpc("dog_lookalikes", { p_dog: d.id, p_dogs: whiteIds, k: 6 });
          // 오늘 온 흰 아이를 우선
          const fp = (la ?? []).map((x: { dog_id: string }) => x.dog_id);
          lookIds = [...new Set([...lookIds.filter((x) => roll.includes(x)), ...fp.filter((x: string) => roll.includes(x)), ...lookIds, ...fp])];
        }
        const look = lookIds.slice(0, white ? 4 : 2).map((id) => (all ?? []).find((w) => w.id === id)).filter(Boolean);
        for (const o of look) {
          content.push({ type: "text", text: `LOOK-ALIKE: ${o!.name}${o!.breed ? ` (${o!.breed})` : ""}` });
          const ps = [...spread(todayOf.get(o!.id) ?? [], 1).map((p) => ["photos", p]), ...recentRefs(o!, 2).map((p) => ["refs", p])].slice(0, 2);
          for (const [bk, p] of ps) { const b = await img(bk, p); if (b) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b } }); }
        }
        content.push({ type: "text", text: `Write the montage for ${d.name}.${white ? " It is a WHITE/cream dog: be extra precise about face structure and the subtle differences from each look-alike." : ""}` });
        let text = "";
        for (let t = 0; t < 3 && !text; t++) {
          const res = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
            body: JSON.stringify({ model: MODEL, max_tokens: 4000, system: SYSTEM, messages: [{ role: "user", content }] }),
          });
          if (res.status === 429 || res.status === 529 || res.status >= 500) { await new Promise((r) => setTimeout(r, 4000 * (t + 1))); continue; }
          if (!res.ok) break;
          const out = await res.json();
          text = (out.content ?? []).filter((c: { type?: string }) => c.type === "text").map((c: { text?: string }) => c.text ?? "").join("");
        }
        const m = text.match(/\{[\s\S]*\}/);
        const f = m ? JSON.parse(m[0]) : null;
        if (!f || typeof f.montage !== "string" || f.montage.length < 60) { failed++; continue; }
        const upd: Record<string, unknown> = {
          features: `${tag} ${f.montage.trim()}\n${String(f.parts ?? "").trim()}`.slice(0, 1400),
        };
        if (typeof f.diff === "string" && f.diff.trim()) upd.tips_ai = f.diff.trim().slice(0, 300);
        if (white && typeof f.face === "string" && f.face.trim().length > 20) upd.face_ai = f.face.trim().slice(0, 400);
        await admin.from("dogs").update(upd).eq("id", d.id);
        results.push({ name: d.name, white, montage: f.montage, diff: f.diff ?? "" });
        done++;
      } catch (e) { failed++; console.error(d.name, String(e)); }
    }
  }));
  return json({ day, targets: target.length, done, failed, left: target.length - i, results });
});
