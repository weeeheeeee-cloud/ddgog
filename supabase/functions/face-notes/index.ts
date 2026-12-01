// 흰 아이 얼굴형 메모 만들기 (한 번 돌리면 dogs.face_ai 에 저장, 분류할 때 '얼굴형'으로 맨 앞에 씀)
// 흰 아이마다 대표 사진 4장 + 가장 닮은 흰 아이 3마리 사진 2장씩을 함께 보여 주고,
// 털·코·꼬리가 아니라 얼굴형(주둥이 길이·폭, 이마·스톱, 눈 크기·간격·위치, 얼굴 윤곽, 머리 대비 얼굴 크기)으로 구분점을 적게 함
// 호출: 내부 작업자 키로 POST { "only_missing": true }  (약 140초 동안 처리, 남으면 다시 부르면 이어서)
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("FACE_MODEL") ?? "claude-sonnet-5-5";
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

const SYSTEM = `You write FACE-SHAPE notes for white dogs at a dog daycare, so another AI can tell look-alike white dogs apart.
All these dogs are white and fluffy, so coat colour, black nose, "round fluffy head", tail plume and clothes are useless.
Look only at the FACE STRUCTURE under the fur, in the photos where the face is visible:
- muzzle: length compared with the skull (very short / short / medium / long), width (narrow / wide / blocky), straight or tapering
- stop and forehead: flat or steep, domed forehead or flat skull
- eyes: size, round or almond, how far apart (close / wide), set high or low on the face, how much the eyes show through the hair
- face outline when the hair frames it: circle / wide oval / tall oval / triangle / square; how big the face is compared with the whole head fluff
- cheeks and jaw: full cheeks, beard length and shape, chin
- ears: where they attach (high/low), hanging or standing, how far from the eyes
Then compare with the look-alikes shown and say what is DIFFERENT in the face.
Reply in Korean only, at most 220 characters, no list numbers, no greeting. Start with the face outline, then muzzle, eyes, then "구분:" with the differences from the named look-alikes.
Use every photo where any part of the face shows, even small or from the side. Only if NO photo shows the face at all, reply exactly: 얼굴 사진 부족`;

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  let onlyMissing = true;
  let ids: string[] | null = null;
  try { const b = await req.json(); onlyMissing = b.only_missing !== false; ids = Array.isArray(b.ids) ? b.ids : null; } catch { /* 기본값 */ }

  const { data: all } = await admin.from("dogs").select("id, name, breed, note, tips_ai, face_ai, dog_refs(path, created_at)").eq("active", true).eq("auto", false);
  const whites = (all ?? []).filter((d) => isWhiteDog(d) && (d.dog_refs ?? []).length);
  const whiteIds = whites.map((d) => d.id);
  let todo = whites.filter((d) => (!onlyMissing || d.face_ai === null) && (!ids || ids.includes(d.id)));
  const started = Date.now();
  const cache = new Map<string, string>();
  const img = async (path: string) => {
    if (cache.has(path)) return cache.get(path)!;
    const { data } = await admin.storage.from("refs").download(path);
    if (!data) return null;
    const b = encodeBase64(new Uint8Array(await data.arrayBuffer()));
    cache.set(path, b);
    return b;
  };
  const recent = (d: { dog_refs?: { path: string; created_at: string }[] }, n: number) =>
    [...(d.dog_refs ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, n).map((r) => r.path);
  let done = 0, failed = 0;
  let i = 0;
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (i < todo.length && Date.now() - started < 130_000) {
      const d = todo[i++];
      try {
        // 닮은 아이: 직원이 고친 기록(서로 헷갈렸던 아이)을 먼저, 그다음 지문이 닮은 흰 아이 — 모두 3마리
        const { data: les } = await admin.from("lessons").select("wrong_dog, right_dog").or(`wrong_dog.eq.${d.id},right_dog.eq.${d.id}`).limit(200);
        const cnt = new Map<string, number>();
        for (const l of les ?? []) { const o = l.wrong_dog === d.id ? l.right_dog : l.wrong_dog; if (o && whiteIds.includes(o)) cnt.set(o, (cnt.get(o) ?? 0) + 1); }
        const confused = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
        const { data: la } = await admin.rpc("dog_lookalikes", { p_dog: d.id, p_dogs: whiteIds, k: 6 });
        const lookIds = [...new Set([...confused, ...(la ?? []).map((x: { dog_id: string }) => x.dog_id)])].slice(0, 3);
        const look = lookIds.map((id) => whites.find((w) => w.id === id)).filter(Boolean);
        const content: unknown[] = [{ type: "text", text: `TARGET: ${d.name}${d.breed ? ` (${d.breed})` : ""}` }];
        for (const p of recent(d, 4)) { const b = await img(p); if (b) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b } }); }
        for (const o of look) {
          content.push({ type: "text", text: `LOOK-ALIKE: ${o!.name}${o!.breed ? ` (${o!.breed})` : ""}` });
          for (const p of recent(o!, 2)) { const b = await img(p); if (b) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b } }); }
        }
        content.push({ type: "text", text: `Write the face-shape note for ${d.name}.` });
        const res = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: MODEL, max_tokens: 2500, system: SYSTEM, messages: [{ role: "user", content }] }),
        });
        if (!res.ok) { failed++; continue; }
        const out = await res.json();
        const text = (out.content ?? []).filter((c: { type?: string }) => c.type === "text").map((c: { text?: string }) => c.text ?? "").join("").trim().slice(0, 400);
        if (text && !text.startsWith("얼굴 사진 부족")) { await admin.from("dogs").update({ face_ai: text }).eq("id", d.id); done++; }
        else { await admin.from("dogs").update({ face_ai: "" }).eq("id", d.id); }
      } catch (e) { failed++; console.error(d.name, String(e)); }
    }
  }));
  const left = todo.length - i;
  return json({ whites: whites.length, done, failed, left });
});
