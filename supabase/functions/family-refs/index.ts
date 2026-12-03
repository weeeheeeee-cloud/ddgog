// 형제견 대표 사진 채우기 (관리용): 가족 폴더에 직원이 확인한 최근 사진을 두 마리 중 누구인지 나눠서
// 대표 사진이 적은 쪽(한 마리씩)에 채워 넣음. 확실한 독사진만 씀
// 호출: 내부 작업자 키로 POST { "parent_id": "...", "target": 12, "days": 21 }
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("SPLIT_MODEL") ?? "claude-opus-5-5";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const SYSTEM = `A dog daycare registered a FAMILY of two dogs under one name. You get the two dogs (A and B) with a description
and a few reference photos each, then numbered new photos from the family folder. For each new photo say which ONE dog is clearly
the main and only dog in it: "A" or "B". Say "none" when both dogs are in it, when the dog is too small, blurred, hidden or seen
only from behind, when it could be either dog, or when it is a different dog. Only answer A or B when you are sure.
Reply with JSON only: {"photos":[{"n":1,"who":"A|B|none"}, ...]}`;

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  const { parent_id, target = 12, days = 21 } = await req.json();
  const { data: kids } = await admin.from("dogs").select("id, name, breed, note, dog_refs(id, path, created_at)").eq("parent_id", parent_id).eq("active", true).order("created_at");
  if (!kids || kids.length !== 2) return json({ error: "가족이 두 마리가 아니에요" }, 400);
  const need = kids.map((d) => Math.max(0, target - (d.dog_refs ?? []).length));
  if (!need[0] && !need[1]) return json({ added: [0, 0], note: "이미 충분해요" });
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const { data: ps } = await admin.from("photos").select("id, thumb_path, vec, dog_ids, confidence, day")
    .gte("day", since).contains("dog_ids", [parent_id]).in("confidence", ["manual", "high"]).eq("status", "done")
    .order("day", { ascending: false }).limit(200);
  const cand = (ps ?? []).filter((p) => (p.dog_ids ?? []).length === 1).slice(0, 36);
  if (!cand.length) return json({ added: [0, 0], note: "가족 폴더에 확인된 사진이 없어요" });
  const b64 = async (bucket: string, path: string) => {
    const { data } = await admin.storage.from(bucket).download(path);
    return data ? encodeBase64(new Uint8Array(await data.arrayBuffer())) : null;
  };
  const content: Record<string, unknown>[] = [];
  for (const [i, d] of kids.entries()) {
    content.push({ type: "text", text: `Dog ${i ? "B" : "A"}: ${d.name}${d.breed ? ` (${d.breed})` : ""}${d.note ? ` — ${d.note}` : ""}` });
    for (const r of [...(d.dog_refs ?? [])].slice(0, 3)) { const x = await b64("refs", r.path); if (x) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: x } }); }
  }
  content.push({ type: "text", text: "New photos from the family folder:" });
  const ok: typeof cand = [];
  for (const p of cand) {
    const x = await b64("photos", p.thumb_path);
    if (!x) continue;
    ok.push(p);
    content.push({ type: "text", text: `[${ok.length}]` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: x } });
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 3000, system: SYSTEM, messages: [{ role: "user", content }] }),
  });
  if (!res.ok) return json({ error: `api ${res.status}` }, 500);
  const out = await res.json();
  const text: string = (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  const m = text.match(/\{[\s\S]*\}/);
  let parsed: { photos?: { n: number; who: string }[] } = {};
  try { parsed = m ? JSON.parse(m[0]) : {}; } catch { return json({ error: "parse" }, 500); }
  const added = [0, 0];
  for (const r of parsed.photos ?? []) {
    const side = r.who === "A" ? 0 : r.who === "B" ? 1 : -1;
    const p = ok[r.n - 1];
    if (side < 0 || !p || added[side] >= need[side]) continue;
    const kid = kids[side];
    const { data: file } = await admin.storage.from("photos").download(p.thumb_path);
    if (!file) continue;
    const path = `${kid.id}-fam-${p.id}.jpg`;
    const up = await admin.storage.from("refs").upload(path, new Uint8Array(await file.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
    if (up.error) continue;
    const { error } = await admin.from("dog_refs").insert({ dog_id: kid.id, path, vec: p.vec, dog_count: 1 });
    if (!error) added[side]++;
  }
  return json({ kids: kids.map((d) => d.name), added, judged: (parsed.photos ?? []).length });
});
