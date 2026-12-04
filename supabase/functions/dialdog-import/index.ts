// 다이얼독 지난 알림장 → 명단·대표 사진·특징 일괄 학습 (관리용)
// 다이얼독 파트너 페이지에서 실행되는 스크립트가 호출. import_tokens 의 토큰이 맞아야만 동작.
//  action "pick": { name, breed, color, images: base64[] (120px 썸네일, 최대 80), labels?: string[] (사진별 날짜) } → { picks, consistent }
//  action "save": { name, breed, color, petId, images: base64[] (512px, 최대 18) }
//                 → 이전 다이얼독 대표 사진 교체 + 부위별 특징(features) 학습 → { dogId, added, created, features }

import { createClient } from "jsr:@supabase/supabase-js@2";
import { decodeBase64, encodeBase64 as encodeB64 } from "jsr:@std/encoding@1/base64";

const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const PICK_MODEL = Deno.env.get("IMPORT_PICK_MODEL") ?? "claude-sonnet-5-5";
const FEATURE_MODEL = Deno.env.get("IMPORT_FEATURE_MODEL") ?? "claude-sonnet-5-5";

let CORS: Record<string, string> = {};
const corsFor = (_origin: string | null) => ({
  "Access-Control-Allow-Origin": "https://dialodog.com",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Headers": "content-type, x-import-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function claude(model: string, system: string, content: unknown[], max = 4000) {
  for (let t = 0; t < 4; t++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: max, system, messages: [{ role: "user", content }] }),
    });
    if (res.status === 429 || res.status === 529 || res.status >= 500) { await new Promise((r) => setTimeout(r, 4000 * (t + 1))); continue; }
    if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const out = await res.json();
    return (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  }
  throw new Error("busy");
}
const parseJson = (text: string) => {
  const m = text.match(/\{[\s\S]*\}/);
  try { return m ? JSON.parse(m[0]) : {}; } catch { return {}; }
};

const PICK_SYSTEM = `You build reference photos for recognizing ONE dog at a Korean dog daycare.
You get small numbered photos from past daily reports (알림장) written for that dog (name, breed, color given).
Most show that dog; some show other dogs, groups, people, food or no dog.
1. Work out which individual dog is the reports' subject: the one appearing most consistently and fitting breed/color.
2. Choose up to MAX photos of THAT dog where it is the only dog or clearly the main subject.
   Staff photos often show only part of a dog, and the system must recognize the dog from those too.
   So deliberately cover MANY VIEWS, not only faces:
   face/front, side profile, top of the head (photographed from above), back of the head,
   the back/등 from above, rear and tail, legs/paws, lying down, sitting, full body, different grooming lengths.
   A partial photo is GOOD if it clearly shows that dog's coat/pattern; skip blurry, tiny or ambiguous ones
   and photos where another dog dominates. Avoid near-duplicates.
3. The photos come from reports spread over MANY months (dates are given). The same dog looks different after
   grooming (long fluffy coat vs short clip), in different seasons and in different clothes/outfits.
   Spread your picks across different dates so that every look is represented: long coat, short clip,
   with clothes (several different outfits) and without clothes. Do not take most picks from one date.
Reply with JSON only: {"picks":[<photo numbers>],"consistent":true|false}`;

const FEATURE_SYSTEM = `You describe ONE dog so that a vision model can recognize it at a dog daycare
even when only PART of the dog is visible (top of head, back of head, back, tail, legs) and the dog wears clothes.
You get the dog's name, breed and reference photos (different days, angles and grooming).
Write in Korean, concrete and visual, only what you can actually see. Never use clothes, collars or harnesses.
Reply with JSON only:
{"note":"<한 줄 요약 40자 이내: 견종·털색·체구>",
 "features":"<부위별 특징, 각 항목 짧게, 줄바꿈으로 구분>\\n얼굴: …\\n정수리·머리통(위에서): …\\n뒤통수·귀: …\\n등·몸통(위/옆): …\\n꼬리·엉덩이: …\\n다리·발: …\\n체형·크기: …\\n털 길이·질감·미용: …"}
Mention patches/markings and their exact positions, colour gradients, ear shape and colour, tail length/curl/plume,
leg length, body length vs height. Keep the whole "features" under 400 Korean characters.
For WHITE or cream curly dogs (many look alike here) always state: nose colour (black / brown / slightly pink),
tear stains (none / light / brown, where), head volume and shape (huge puffy round vs small/narrow), muzzle length.`;

Deno.serve(async (req) => {
  CORS = corsFor(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const tok = req.headers.get("x-import-token") ?? "";
  const { data: okTok } = tok
    ? await admin.from("import_tokens").select("token").eq("token", tok).gt("expires_at", new Date().toISOString()).maybeSingle()
    : { data: null };
  if (!okTok) return json({ error: "forbidden" }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad request" }, 400); }
  const name = String(body.name ?? "").trim();
  const breed = String(body.breed ?? "").trim();
  const color = String(body.color ?? "").trim();

  try {
    // ---- 명단(이름) 목록
    if (body.action === "list") {
      const { data } = await admin.from("dogs").select("id, name, auto, active, dd_pet_id");
      return json({ dogs: data ?? [] });
    }

    // ---- 형제를 한 이름으로 등록한 경우(예: 비비모모): 대표 사진에서 아이들을 나눠 각자 특징 정리
    if (body.action === "siblings") {
      const { data: d } = await admin.from("dogs").select("id, name, note, tips, dog_refs(path, created_at)").eq("id", String(body.dogId)).single();
      if (!d) return json({ error: "no dog" }, 404);
      const refs = (d.dog_refs ?? []).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 24);
      const content: Record<string, unknown>[] = [{ type: "text", text: `Name: ${d.name} (this name covers SEVERAL dogs from the same family, e.g. 비비모모 = 비비 + 모모)` }];
      for (const r of refs) {
        const { data } = await admin.storage.from("refs").download(r.path);
        if (data) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeB64(new Uint8Array(await data.arrayBuffer())) } });
      }
      const text = await claude(FEATURE_MODEL, `These reference photos belong to ONE name that covers 2 or more sibling dogs living together.
Work out how many different dogs appear and describe EACH so a vision model recognizes any of them, even from behind or above.
Never use clothes. Korean. Reply JSON only:
{"count":<n>,"note":"<한 줄 40자: 예 '프렌치불독 두 마리: ①점박이 ②블랙탄'>",
 "tips":"<이 이름에 속하는 아이들 각각의 핵심 구분점, 160자 이내>",
 "features":"※ 여러 마리를 한 이름으로 등록. 아래 중 하나와 맞으면 이 이름\n[아이 ①: …]\n얼굴: …\n…\n[아이 ②: …]\n… (각 아이: 얼굴/정수리·뒤통수·귀/등·몸통/꼬리/다리/체형·털, 전체 600자 이내)"}`, content, 5000);
      const f = parseJson(text);
      const upd: Record<string, unknown> = {};
      if (typeof f.features === "string" && f.features.length > 40) upd.features = f.features.slice(0, 900);
      if (typeof f.note === "string") upd.note = f.note.slice(0, 80);
      if (typeof f.tips === "string") upd.tips_ai = f.tips.slice(0, 200);
      if (Object.keys(upd).length) await admin.from("dogs").update(upd).eq("id", d.id);
      return json({ name: d.name, count: f.count, note: f.note, tips: f.tips });
    }

    // ---- 대표 사진 새로 만들기 (2026-12): 최근 1개월 알림장에서 독사진만 골라 얼굴·피트니스·산책으로 모으고 기존 대표 사진을 모두 바꿈
    if (body.action === "rebuild-info") {
      const petId = String(body.petId ?? "");
      const { data: dog } = await admin.from("dogs").select("id, name, breed, note").eq("dd_pet_id", petId).eq("auto", false).maybeSingle();
      if (!dog) return json({ error: "no dog" }, 404);
      const { data: kids } = await admin.from("dogs").select("id, name, note").eq("parent_id", dog.id).eq("active", true);
      return json({ dog, kids: kids ?? [] });
    }
    if (body.action === "rebuild-pick") {
      const imgs = ((Array.isArray(body.images) ? body.images : []).filter(Boolean) as string[]).slice(0, body.stage === 2 ? 40 : 80);
      const fam = (Array.isArray(body.family) ? body.family : []) as { name: string; note?: string }[];
      const famText = fam.length >= 2
        ? `\nThis name covers ${fam.length} SIBLING dogs that live together: ${fam.map((k, i) => `[${i + 1}] ${k.name}${k.note ? ` (${k.note})` : ""}`).join(", ")}.\n` +
          "For this family, a photo is OK when ONLY these siblings appear (one of them alone, or the siblings together) and no other dog.\n"
        : "\nCOUNT THE DOGS: a photo is OK only when exactly ONE dog (this dog) is visible. Skip every photo with two or more dogs, even if another dog is small, at the edge or in the background.\n";
      const head = `Dog: ${name}${breed ? ` / breed: ${breed}` : ""}${color ? ` / color: ${color}` : ""}${famText}`;
      const content: Record<string, unknown>[] = [{ type: "text", text: head }];
      const labels = Array.isArray(body.labels) ? body.labels.map(String) : [];
      imgs.forEach((data, i) => {
        content.push({ type: "text", text: `Photo ${i + 1}${labels[i] ? ` (${labels[i]})` : ""}:` });
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
      });
      if (body.stage !== 2) {
        const sys = `You help rebuild reference photos for recognizing a dog at a Korean dog daycare.
You get small photos from one month of daily reports (알림장) written for this dog. Some photos show other dogs, groups, people, food or no dog.
First work out which dog is the reports' subject (the one appearing most consistently, fitting breed/colour).
Then list the photos that are usable: the subject is clearly visible, not blurry, not tiny, and the dog-count rule below holds.
Tag each usable photo with its scene: "fitness" (on fitness equipment: balance disc, peanut ball, platform, cavaletti, wobble board),
"walk" (outdoors on a walk: street, park, grass, pavement, leash), or "indoor" (inside the daycare, not on equipment),
and "face": true when the dog's face (both eyes, nose, muzzle) is clearly visible and large enough to judge its shape.
Reply with JSON only: {"ok":[{"n":<photo number>,"scene":"fitness"|"walk"|"indoor","face":true|false}]}`;
        const p = parseJson(await claude(PICK_MODEL, sys, content, 4000));
        const ok = (Array.isArray(p.ok) ? p.ok : []).filter((x: { n: number }) => Number(x.n) >= 1 && Number(x.n) <= imgs.length)
          .map((x: { n: number; scene: string; face: boolean }) => ({ i: Number(x.n) - 1, scene: String(x.scene), face: x.face === true }));
        return json({ ok });
      }
      const sys = `You choose the final reference photos for recognizing a dog at a Korean dog daycare. Photos are larger now: check them carefully.
Use ONLY photos where the dog-count rule holds (look again: reject any photo with another dog anywhere in it) and the subject is sharp.
Choose:
- "face": up to 5 photos where the FACE is shown best — sharp, large, both eyes, nose and muzzle clearly visible, from the front or three-quarter view. These matter most: pick the clearest faces.
- "fitness": up to 5 photos on fitness equipment from DIFFERENT angles (front, side, back, from above, standing, sitting). No near-duplicates.
- "walk": up to 5 walk/outdoor photos from DIFFERENT angles. No near-duplicates.
A photo goes in one list only. Fewer is fine if there are not enough good ones; never pad with poor photos.` +
        (fam.length >= 2 ? `\nFor this sibling family, balance the picks so each sibling gets about half, and for every pick say who is in it: "who": <sibling number>, or 0 when the siblings are together.` : "") +
        `\nReply with JSON only: {"face":[<n>],"fitness":[<n>],"walk":[<n>]${fam.length >= 2 ? ',"who":{"<n>":<0|1|2>}' : ""}}`;
      const p = parseJson(await claude(PICK_MODEL, sys, content, 4000));
      const nums = (a: unknown) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter((n) => n >= 1 && n <= imgs.length))].map((n) => n - 1);
      const used = new Set<number>();
      const take = (a: unknown, max: number) => nums(a).filter((i) => !used.has(i) && used.add(i)).slice(0, max);
      const out = { face: take(p.face, 5), fitness: take(p.fitness, 5), walk: take(p.walk, 5), who: {} as Record<number, number> };
      if (p.who && typeof p.who === "object") for (const [k, v] of Object.entries(p.who)) out.who[Number(k) - 1] = Number(v);
      return json(out);
    }
    if (body.action === "rebuild-save") {
      const petId = String(body.petId ?? "");
      const { data: dog } = await admin.from("dogs").select("id, name").eq("dd_pet_id", petId).eq("auto", false).maybeSingle();
      if (!dog) return json({ error: "no dog" }, 404);
      const { data: kids } = await admin.from("dogs").select("id").eq("parent_id", dog.id).eq("active", true);
      const kidIds = (kids ?? []).map((k) => k.id);
      const items = (Array.isArray(body.items) ? body.items : []) as { b64: string; kind: string; who?: string | null }[];
      if (items.length < 3) return json({ error: "too few", n: items.length }, 400);
      // 먼저 새 사진을 올리고, 다 올라가면 예전 대표 사진 기록을 지움 (파일은 남겨 둠: refs_backup_20261204 로 되돌릴 수 있음)
      const rows: { dog_id: string; path: string; dog_count: number }[] = [];
      let i = 0;
      for (const it of items) {
        const path = `${dog.id}-rb-${Date.now()}-${i++}-${it.kind}.jpg`;
        const bytes = decodeBase64(it.b64);
        const up = await admin.storage.from("refs").upload(path, bytes, { contentType: "image/jpeg" });
        if (up.error) continue;
        const together = it.who === "both";
        rows.push({ dog_id: dog.id, path, dog_count: together ? 2 : 1 });
        // 형제견 한 마리 사진은 그 아이에게도 (같은 파일 경로는 두 번 못 쓰므로 복사본으로)
        if (it.who && it.who !== "both" && kidIds.includes(it.who)) {
          const kp = path.replace(/\.jpg$/, "-k.jpg");
          const up2 = await admin.storage.from("refs").upload(kp, bytes, { contentType: "image/jpeg" });
          if (!up2.error) rows.push({ dog_id: it.who, path: kp, dog_count: 1 });
        }
      }
      const parentRows = rows.filter((r) => r.dog_id === dog.id);
      if (parentRows.length < 3) return json({ error: "upload failed", n: parentRows.length }, 500);
      const ids = [dog.id, ...kidIds];
      // 새 사진을 먼저 넣고, 성공하면 예전 것을 지움 (실패해도 대표 사진이 비지 않게)
      const { data: oldRows } = await admin.from("dog_refs").select("id").in("dog_id", ids);
      const { error: insErr } = await admin.from("dog_refs").insert(rows);
      if (insErr) return json({ error: "insert failed: " + insErr.message }, 400);
      const oldIds = (oldRows ?? []).map((r) => r.id);
      for (let k = 0; k < oldIds.length; k += 200) await admin.from("dog_refs").delete().in("id", oldIds.slice(k, k + 200));
      const first = (k: string) => rows.find((r) => r.dog_id === k)?.path;
      await admin.from("dogs").update({ ref_path: first(dog.id) }).eq("id", dog.id);
      for (const k of kidIds) if (first(k)) await admin.from("dogs").update({ ref_path: first(k) }).eq("id", k);
      return json({ dogId: dog.id, name: dog.name, parent: parentRows.length, kids: rows.length - parentRows.length });
    }

    const images = (Array.isArray(body.images) ? body.images : []).filter(Boolean) as string[];
    if (!name || !images.length) return json({ error: "name and images required" }, 400);

    // ---- 대표 사진 고르기 (작은 썸네일로)
    if (body.action === "pick") {
      const max = Math.max(1, Math.min(20, Number(body.max) || 16));
      const imgs = images.slice(0, 80);
      const content: Record<string, unknown>[] = [{
        type: "text", text: `Dog: ${name}${breed ? ` / breed: ${breed}` : ""}${color ? ` / color: ${color}` : ""}\nMAX = ${max}`,
      }];
      const labels = Array.isArray(body.labels) ? body.labels.map(String) : [];
      imgs.forEach((data, i) => {
        content.push({ type: "text", text: `Photo ${i + 1}${labels[i] ? ` (${labels[i]})` : ""}:` });
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
      });
      const sys = body.multi ? PICK_SYSTEM + `\nIMPORTANT: this name actually covers 2 or more SIBLING dogs that live together (e.g. 비비모모 = 비비 + 모모).
Treat each of them as a subject: pick good photos of EACH sibling (balanced), including photos where they are together.` : PICK_SYSTEM;
      const text = await claude(PICK_MODEL, sys, content, 4000);
      const p = parseJson(text);
      const picks = [...new Set((Array.isArray(p.picks) ? p.picks : []).map(Number)
        .filter((n: number) => n >= 1 && n <= imgs.length))].slice(0, max).map((n) => (n as number) - 1);
      return json({ picks, consistent: p.consistent !== false, ...(picks.length ? {} : { raw: text.slice(0, 300) }) });
    }

    // ---- 저장: 예전 다이얼독 대표 사진 교체 + 특징 학습
    if (body.action === "save") {
      const imgs = images.slice(0, 18);
      const petId = String(body.petId ?? "") || null;
      const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();
      const { data: all } = await admin.from("dogs").select("id, name, note, ref_path, auto, dd_pet_id");
      // (같은 이름이어도 다이얼독 번호가 다르면 다른 아이)
      const named = (all ?? []).filter((d) => !d.auto);
      // 이름은 짧게(괄호 없이), 견종은 따로. 같은 이름 아이는 다이얼독 번호(petId)로 구분하고 화면에서 고르게 함
      const rawName = String(body.dbName ?? name);
      const wanted = rawName.replace(/\s*\([^)]*\)\s*$/, "").trim() || rawName;
      const breedOf = breed || (rawName.match(/\(([^)]*)\)\s*$/)?.[1] ?? "") || null;
      let dog = (petId && named.find((d) => d.dd_pet_id === petId)) ||
        named.find((d) => (!petId || !d.dd_pet_id) && norm(d.name) === norm(wanted)) || null;
      let created = false;
      if (!dog) {
        const { data, error } = await admin.from("dogs").insert({ name: wanted, breed: breedOf, auto: false, active: true, dd_pet_id: petId })
          .select("id, name, note, ref_path, auto, dd_pet_id").single();
        if (error || !data) return json({ error: "dog insert failed" }, 500);
        dog = data;
        created = true;
      }

      // 특징 먼저 (사진이 좋으니 Sonnet 으로)
      const content: Record<string, unknown>[] = [{ type: "text", text: `Dog: ${name}${breed ? ` / breed: ${breed}` : ""}${color ? ` / color: ${color}` : ""}` }];
      imgs.forEach((data) => content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } }));
      const f = parseJson(await claude(FEATURE_MODEL, FEATURE_SYSTEM, content, 4000));
      const features = typeof f.features === "string" ? f.features.slice(0, 700) : null;
      const note = typeof f.note === "string" ? f.note.slice(0, 80) : null;

      // 예전에 다이얼독에서 가져온 대표 사진(-dd-)만 지우고 교체. 직원이 올린 사진·학습 사진은 그대로
      const { data: old } = await admin.from("dog_refs").select("id, path").eq("dog_id", dog.id);
      const oldDd = (old ?? []).filter((r) => r.path.includes("-dd-"));
      let added = 0;
      const newPaths: string[] = [];
      for (const b64 of imgs) {
        const path = `${dog.id}-dd-${Date.now()}-${added}.jpg`;
        const up = await admin.storage.from("refs").upload(path, decodeBase64(b64), { contentType: "image/jpeg" });
        if (up.error) continue;
        await admin.from("dog_refs").insert({ dog_id: dog.id, path });
        newPaths.push(path);
        added++;
      }
      if (added >= 3 && oldDd.length) {
        await admin.from("dog_refs").delete().in("id", oldDd.map((r) => r.id));
        await admin.storage.from("refs").remove(oldDd.map((r) => r.path));
      }
      const upd: Record<string, unknown> = { dd_pet_id: petId };
      if (features) upd.features = features;
      if (note) upd.note = note;
      if (!dog.ref_path || (added >= 3 && oldDd.some((r) => r.path === dog!.ref_path))) upd.ref_path = newPaths[0] ?? dog.ref_path;
      await admin.from("dogs").update(upd).eq("id", dog.id);
      return json({ dogId: dog.id, name: dog.name, added, removed: added >= 3 ? oldDd.length : 0, created, features });
    }
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
  return json({ error: "unknown action" }, 400);
});
