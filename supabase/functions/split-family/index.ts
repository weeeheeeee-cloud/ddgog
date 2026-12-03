// 형제견 나누기 (한 번만 쓰는 관리용): 두 마리를 한 이름으로 등록한 아이의 대표 사진을
// 두 마리(A/B)로 나눔. 결과만 돌려주고 DB는 바꾸지 않음 (확인 후 따로 반영)
// 호출: 내부 작업자 키로 POST { "dog_id": "...", "hint": "빵이=흰 푸들, 뚱이=은회색 푸들" }
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("SPLIT_MODEL") ?? "claude-opus-5-5";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const SYSTEM = `You help a dog daycare fix its reference album. One entry in the album is a FAMILY of TWO different dogs
registered under one name, so its reference photos mix two dogs. Sort the photos into the two dogs.
First look at all photos and work out what the two dogs look like (breed, coat colour and pattern, coat texture and length,
grooming, size, face shape: muzzle length, eyes, ears, tail). Call the two dogs A and B. If the hint gives names, use them for A and B.
Then for EVERY photo say which dog is the MAIN dog: "A", "B", "both" (both clearly shown), or "none" (neither dog clearly shown,
another dog, or too unclear).
The two dogs can look very similar (e.g. two white bichons): then use face shape, size, ears, tail, grooming and tear stains,
and use "none" for photos you cannot tell apart rather than guessing.
Reply with JSON only:
{"A":{"name":"<name from hint or empty>","desc":"<한국어 120자 이내: 생김새·구분점>"},"B":{"name":"...","desc":"..."},
 "same_look":true|false,"photos":[{"n":1,"who":"A|B|both|none"}, ...]}
"same_look": true if the two dogs are so alike that most photos cannot be told apart.`;

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  const { dog_id, hint = "" } = await req.json();
  const { data: d } = await admin.from("dogs").select("id, name, breed, note, tips, dog_refs(id, path, created_at)").eq("id", dog_id).single();
  if (!d) return json({ error: "no dog" }, 404);
  const refs = [...(d.dog_refs ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(0, 40);
  const content: Record<string, unknown>[] = [{ type: "text", text:
    `Family name: ${d.name}${d.breed ? ` (${d.breed})` : ""}${d.note ? ` — ${d.note}` : ""}${d.tips ? ` | staff notes: ${d.tips}` : ""}` +
    `${hint ? `\nHint from the owner: ${hint}` : ""}\nReference photos:` }];
  const ok: typeof refs = [];
  for (const r of refs) {
    try {
      const { data } = await admin.storage.from("refs").download(r.path);
      if (!data) continue;
      ok.push(r);
      content.push({ type: "text", text: `[${ok.length}]` });
      content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(new Uint8Array(await data.arrayBuffer())) } });
    } catch { /* 건너뜀 */ }
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, system: SYSTEM, messages: [{ role: "user", content }] }),
  });
  if (!res.ok) return json({ error: `api ${res.status}`, body: (await res.text()).slice(0, 300) }, 500);
  const out = await res.json();
  const text: string = (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  const m = text.match(/\{[\s\S]*\}/);
  let parsed: { A?: unknown; B?: unknown; same_look?: boolean; photos?: { n: number; who: string }[] } = {};
  try { parsed = m ? JSON.parse(m[0]) : {}; } catch { return json({ error: "parse", text: text.slice(0, 500) }, 500); }
  const photos = (parsed.photos ?? []).map((p) => ({ ref_id: ok[p.n - 1]?.id, path: ok[p.n - 1]?.path, who: p.who })).filter((p) => p.ref_id);
  return json({ dog: d.name, A: parsed.A, B: parsed.B, same_look: parsed.same_look, photos });
});
