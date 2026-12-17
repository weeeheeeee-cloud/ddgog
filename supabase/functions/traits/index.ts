// 생김새 읽기: 사진 속 주인공 강아지의 털 색·털 길이·귀·얼굴 길이·옷을 정해진 낱말로 적어 둠
//  - 대표 사진(dog_refs.traits)과 새 사진(photos.traits)을 '같은 잣대'로 읽어서, 명백히 다르게 생긴 아이를 AI 비교 전에 뺌 (DB 함수 rank_candidates)
// 호출(내부 작업자 키): POST { "photo_ids": [...] } 또는 { "ref_ids": [...] }
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("TRAITS_MODEL") ?? "claude-haiku-5-5";
// 생각 과정 없이 바로 답하게 (짧은 답이라 필요 없고, 돈만 더 듦)
const THINK_OFF = (Deno.env.get("TRAITS_THINK") ?? "off") === "off";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const SYSTEM = `Describe the MAIN dog (biggest, in focus, nearest the centre) of a dog-daycare photo using fixed words only.
Judge the real coat colour: ignore coloured light, shadow, grass reflections and clothes. A white dog in shadow is still white.
Reply with JSON only:
{"head":"<colour of the head>","body":"<colour of the body coat that is visible>","coat":"curly|wavy|fluffy_straight|smooth_short|wiry","len":"short|medium|long","ears":"erect|drop|hidden","muzzle":"flat|short|medium|long","view":"face|side|back|top","wear":"<clothes or harness: main colour + type in Korean, e.g. 분홍 조끼, 보라 하네스; 없음 if none>","seen":"clear|partly|poor"}
Colours (pick ONE each): white, cream, apricot, orange, brown, dark_brown, gray, black, black_tan, black_white, brown_white, orange_white, merle, sable, unknown.
- black_tan: black with tan/brown marks. black_white: black with clear white patches. orange/apricot: ginger or peach tones; cream: very pale beige.
- coat: curly = poodle or bichon curls; fluffy_straight = pomeranian, spitz, shiba or husky double coat that stands off; smooth_short = flat short hair; wavy = maltese, yorkie or shih tzu type hair.
- ears: hidden = buried in the hair, cannot tell. Use "unknown" for anything that cannot be seen.`;

// deno-lint-ignore no-explicit-any
async function read(admin: any, bucket: string, path: string) {
  const { data } = await admin.storage.from(bucket).download(path);
  if (!data) throw new Error("no file");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 1200, ...(THINK_OFF ? { thinking: { type: "disabled" } } : {}), system: SYSTEM, messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(new Uint8Array(await data.arrayBuffer())) } },
      { type: "text", text: "Main dog?" },
    ] }] }),
  });
  if (!res.ok) throw new Error(`api ${res.status} ${(await res.text()).slice(0, 120)}`);
  const out = await res.json();
  const text: string = (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`no json: ${out.stop_reason} ${out.usage?.output_tokens} ${text.slice(0, 60)}`);
  return { t: JSON.parse(m[0]), u: out.usage };
}

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  const body = await req.json().catch(() => ({}));
  const isRef = Array.isArray(body.ref_ids);
  const ids: string[] = (isRef ? body.ref_ids : body.photo_ids ?? []).slice(0, 100);
  const { data: rows, error } = isRef
    ? await admin.from("dog_refs").select("id, path, crop_path").in("id", ids)
    : await admin.from("photos").select("id, thumb_path, crop_path").in("id", ids);
  if (error) return json({ error: error.message }, 500);
  let done = 0, inTok = 0, outTok = 0, i = 0; const errs: string[] = []; const started = Date.now();
  const list = rows ?? [];
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, async () => {
    while (i < list.length && Date.now() - started < 110_000) {
      // deno-lint-ignore no-explicit-any
      const r = list[i++] as any;
      try {
        const { t, u } = await read(admin, isRef ? "refs" : "photos", r.crop_path || (isRef ? r.path : r.thumb_path));
        const { error: e } = await admin.from(isRef ? "dog_refs" : "photos").update({ traits: t }).eq("id", r.id);
        if (e) throw new Error(e.message);
        done++; inTok += u?.input_tokens ?? 0; outTok += u?.output_tokens ?? 0;
      } catch (e) { errs.push(String(e).slice(0, 120)); }
    }
  }));
  return json({ done, total: ids.length, inTok, outTok, errs: errs.slice(0, 3), failed: errs.length });
});
