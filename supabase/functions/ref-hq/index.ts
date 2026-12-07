// DB 대표 사진 화질 올리기 + 첫 대표 사진을 얼굴 사진으로 (2026-12, 관리용)
// 다이얼독 파트너 페이지에서 실행되는 스크립트가 호출. import_tokens 의 토큰이 맞아야만 동작.
//  action "info":    { petId } → 그 아이(와 형제견 나눔 아이)의 대표 사진 목록 + 1시간짜리 보기 주소
//  action "replace": { petId, refId, b64 } → 같은 파일 이름 그대로 고화질 사진으로 덮어씀 (형제견 복사본 -k 도 같이)
//                    잘라 낸 사진(crop_path)·지문(vec)은 그대로 둠
//  action "cover":   { petId, refId } 이미 있는 사진을 첫 대표 사진으로
//                    { petId, b64 }   알림장 사진을 새로 넣고 첫 대표 사진으로
//                    (첫 대표 사진 = 가장 앞 순서 + 명단 카드 얼굴 사진 ref_path)
//  action "best-face": { petId, images: base64[] (448px, 최대 16), family?: string[] } → { best: <번호 0부터> | -1 }

import { createClient } from "jsr:@supabase/supabase-js@2";
import { decodeBase64 } from "jsr:@std/encoding@1/base64";

const CORS = {
  "Access-Control-Allow-Origin": "https://dialodog.com",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Headers": "content-type, x-import-token, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const PICK_MODEL = Deno.env.get("IMPORT_PICK_MODEL") ?? "claude-sonnet-5-5";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const tok = req.headers.get("x-import-token") ?? "";
  const { data: okTok } = tok
    ? await admin.from("import_tokens").select("token").eq("token", tok).gt("expires_at", new Date().toISOString()).maybeSingle()
    : { data: null };
  if (!okTok) return json({ error: "forbidden" }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad request" }, 400); }

  try {
    const petId = String(body.petId ?? "");
    const { data: dog } = await admin.from("dogs").select("id, name, breed, ref_path").eq("dd_pet_id", petId).eq("auto", false).maybeSingle();
    if (!dog) return json({ error: "no dog" }, 404);
    const { data: kids } = await admin.from("dogs").select("id, name, ref_path").eq("parent_id", dog.id).eq("active", true);
    const ids = [dog.id, ...(kids ?? []).map((k) => k.id)];
    const { data: refs } = await admin.from("dog_refs").select("id, dog_id, path, created_at").in("dog_id", ids).order("created_at");
    const mine = refs ?? [];

    if (body.action === "info") {
      const own = mine.filter((r) => r.dog_id === dog.id);
      const { data: urls } = own.length ? await admin.storage.from("refs").createSignedUrls(own.map((r) => r.path), 3600) : { data: [] };
      return json({
        dog, kids: kids ?? [],
        refs: own.map((r, i) => ({ id: r.id, path: r.path, created_at: r.created_at, url: urls?.[i]?.signedUrl ?? null })),
      });
    }

    if (body.action === "best-face") {
      const imgs = ((Array.isArray(body.images) ? body.images : []).filter(Boolean) as string[]).slice(0, 16);
      if (!imgs.length) return json({ best: -1 });
      const fam = (Array.isArray(body.family) ? body.family : []).map(String);
      const rule = fam.length >= 2
        ? `This name covers sibling dogs that live together (${fam.join(", ")}). A photo of one sibling alone is best; the siblings together is OK. No other dog.`
        : "Exactly ONE dog must be visible (this dog). Reject any photo with another dog anywhere in it.";
      const content: Record<string, unknown>[] = [{ type: "text", text: `Dog: ${dog.name}${dog.breed ? ` / breed: ${dog.breed}` : ""}\n${rule}` }];
      imgs.forEach((data, i) => {
        content.push({ type: "text", text: `Photo ${i + 1}:` });
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
      });
      const sys = `You choose the ONE cover photo for a dog's profile at a Korean dog daycare. Staff use it to recognize the dog at a glance.
Pick the photo where the dog's FACE is shown best: sharp (not blurry), large in the frame, from the front or three-quarter view,
both eyes, nose and muzzle clearly visible, good light, not cut off, mouth/eyes not hidden by hands, toys or clothes hoods.
Reply with JSON only: {"best":<photo number>} or {"best":0} if none qualifies.`;
      let best = -1;
      let raw = "";
      for (let t = 0; t < 4; t++) {
        const res = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: PICK_MODEL, max_tokens: 1000, system: sys, messages: [{ role: "user", content }] }),
        });
        if (res.status === 429 || res.status === 529 || res.status >= 500) { raw = `busy ${res.status}`; await new Promise((r) => setTimeout(r, 4000 * (t + 1))); continue; }
        if (!res.ok) return json({ error: `Claude API ${res.status}: ${(await res.text()).slice(0, 200)}` }, 500);
        const out = await res.json();
        const text = (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
        raw = text.slice(0, 300);
        const m = text.match(/"best"\s*:\s*(\d+)/);
        const n = m ? Number(m[1]) : 0;
        best = n >= 1 && n <= imgs.length ? n - 1 : -1;
        break;
      }
      return json({ best, raw });
    }

    if (body.action === "replace") {
      const r = mine.find((x) => x.id === String(body.refId ?? ""));
      if (!r) return json({ error: "no ref" }, 404);
      const bytes = decodeBase64(String(body.b64 ?? ""));
      if (bytes.length < 20000) return json({ error: "too small" }, 400);
      const up = await admin.storage.from("refs").upload(r.path, bytes, { contentType: "image/jpeg", upsert: true });
      if (up.error) return json({ error: up.error.message }, 500);
      // 형제견에게 나눠 준 복사본도 같은 사진이면 같이 바꿈
      const copy = mine.find((x) => x.path === r.path.replace(/\.jpg$/, "-k.jpg"));
      if (copy) await admin.storage.from("refs").upload(copy.path, bytes, { contentType: "image/jpeg", upsert: true });
      return json({ ok: true, path: r.path, kb: Math.round(bytes.length / 1024), copy: !!copy });
    }

    if (body.action === "cover") {
      const own = mine.filter((r) => r.dog_id === dog.id);
      const first = own[0]?.created_at ? new Date(own[0].created_at).getTime() : Date.now();
      const before = new Date(first - 60_000).toISOString();
      let path: string;
      if (body.refId) {
        const r = own.find((x) => x.id === String(body.refId));
        if (!r) return json({ error: "no ref" }, 404);
        if (own[0]?.id !== r.id) await admin.from("dog_refs").update({ created_at: before }).eq("id", r.id);
        path = r.path;
      } else {
        const bytes = decodeBase64(String(body.b64 ?? ""));
        if (bytes.length < 20000) return json({ error: "too small" }, 400);
        path = `${dog.id}-cover-${Date.now()}.jpg`;
        const up = await admin.storage.from("refs").upload(path, bytes, { contentType: "image/jpeg" });
        if (up.error) return json({ error: up.error.message }, 500);
        const { error } = await admin.from("dog_refs").insert({ dog_id: dog.id, path, dog_count: 1, created_at: before });
        if (error) return json({ error: error.message }, 500);
      }
      await admin.from("dogs").update({ ref_path: path }).eq("id", dog.id);
      return json({ ok: true, name: dog.name, path, reused: !!body.refId });
    }
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
  return json({ error: "unknown action" }, 400);
});
