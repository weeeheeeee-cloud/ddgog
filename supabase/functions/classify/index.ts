// 댕겨올개 사진 분류 Edge Function
// 기준 사진(등록한 강아지 + AI가 자동으로 만든 "새 강아지" 그룹)과 새 사진을 Claude 에게 보내서
// 어떤 강아지인지 판별합니다. 처음 보는 강아지면 새 그룹을 자동으로 만듭니다.
// 필요한 Secret: ANTHROPIC_API_KEY  (선택: CLASSIFY_MODEL)

import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("CLASSIFY_MODEL") ?? "claude-haiku-5-5";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-worker-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SYSTEM = `You identify individual dogs in photos taken at a dog daycare.
You may also get "past mistakes": photos that were matched to the wrong dog before, with the correct answer.
Study them: the same look-alike dogs come every day, so do not repeat those mistakes.
You get numbered known dogs, each with one or more reference photos taken from different angles
(front, side, back, lying down…), possibly none yet. Some dogs also have
"today's look": a photo of the same dog taken TODAY and confirmed by staff, showing what it looks like today.
Then you get ONE new photo, also taken today. Decide which known dogs appear in it.

How to recognize a dog — the face is NOT required. Use every clue together:
- Coat: color, pattern, patches and their positions, coat length and texture, grooming cut.
- Body: size, build, leg length, tail shape and how it is carried, ear shape and set.
- Clothes and accessories (outfit, harness, collar, bandana, hair clip): dogs wear the same
  ones all day, so a match with "today's look" is a useful clue. The older reference photo
  may show different clothes, so an outfit difference from it does not rule a dog out.
  BUT many dogs here wear similar outfits (pink harnesses, padded vests, knit sweaters). For WHITE dogs,
  clothes alone NEVER decide: the dog's own body (head shape, ears, nose, tear stains, size, legs, tail)
  must also fit. If the clothes point to one white dog but the body points to another, trust the body.
- A dog seen from the back or side, or with its face hidden, can still be matched when
  coat, body and clothes clearly fit one known dog and no other.
Several dogs can share the same name (e.g. two "쿠키": a Pomeranian and a Jack Russell). They are told apart by the
breed in brackets and by their numbers — always answer with the number, and never mix up dogs that only share a name.
Many dogs look alike (e.g. several white Maltese, several Australian Shepherds). Only match when the
specific dog is the same. Clothes change from day to day, so the body itself decides.
WHITE DOGS — DECIDE BY FACE SHAPE: this daycare has many white fluffy dogs (bichons, maltipoos, maltese, cotons).
For them coat colour, "black nose", "round fluffy head", "no tear stains", tail plume, fluffy legs and clothes fit almost
every dog and are NOT evidence. The ONLY reliable clue is the FACE STRUCTURE under the fur. For the main white dog, look at:
- muzzle length compared with the skull (very short / short / medium / long) and its width (narrow, wide, blocky, tapering)
- stop and forehead (flat or steep, domed or flat)
- eyes: size, round or almond, distance between them, set high or low, how much they show through the hair
- face outline framed by the hair (circle, wide oval, tall oval, triangle, square) and how big the face is inside the head fluff
- cheeks, beard and chin; where the ears attach and how far they are from the eyes
Compare this with each white candidate's "얼굴형" note and with the faces in its reference photos (not with their fur).
Pick a white dog only when its face shape fits AND fits better than every other white candidate.
If the face is not visible (back of the head, from above, face hidden, too small or blurred), do NOT put a white dog in "sure".
If two white candidates have a similar face, do NOT put either in "sure".
Some entries are TWO dogs under one name (siblings, e.g. "빵이뚱이" = 빵이 + 뚱이; the note then contains "+").
Such an entry is NOT a catch-all for white dogs: match it only when the photo clearly shows one of those two
specific dogs by its own points (for 빵이뚱이: a grey face/ears means 뚱이).
CLOTHES ARE A REAL CLUE, BUT NOT THE FIRST ONE: a dog wears the clothes it came in that day, so the same outfit, harness,
collar or hair clip as in a photo from TODAY clearly supports that dog. Staff sometimes take clothes off or put them on,
so a different outfit or no outfit does NOT rule a dog out, and other dogs may wear similar clothes. Weigh clothes TOGETHER
with the dog itself: face shape, eyes, muzzle length, nose colour, tear stains, ears, coat colour and texture, grooming cut,
body size and build, legs and PAWS (size, shape, fur on the feet, colour), and TAIL (length, shape, how it is carried).
When clothes and body point the same way, be confident. When they disagree, trust the body.
Many dogs come with "부위별 특징" (what the face, top of the head, back of the head, back, tail and legs look like).
Staff photos often show only part of a dog (just the head from above, the back of the head, the back, the rear),
so compare the visible part with that dog's matching body-part description and reference photos of the same view.
Some dogs come with "구분" (distinguishing points) written by staff or found by comparing look-alikes,
e.g. tail length, a spot on the face, ear color, size. These are DECISIVE: before choosing between
similar dogs, look for each listed point in the new photo. If the point that would decide is not
visible (e.g. the tail is hidden) and two look-alikes still fit, set confidence "low".

The photos are sent to each dog's owner, so decide which dogs this photo should be sent to.
- The photo's main subject (the dog the photo was clearly taken of: biggest, in focus, centred) always counts,
  even if its face is hidden (back of the head, back, from above). Identify it from body, coat and clothes.
- Any OTHER dog in the photo counts only if its FACE is clearly visible (eyes and muzzle seen) and it is a
  real part of the picture (posing or playing together with the main dog, side by side, a group shot).
- Leave out every other dog: dogs in the background, dogs whose face is not visible (sniffing the ground,
  turned away, head down or cut off), dogs that are small, blurred or cut off at the edge. Their owners
  would not want this photo, so do NOT list them in "dogs" and do NOT count them in "unknown_main".
In the reply, "MAIN dogs" means exactly these dogs that are properly shown.

Reply with JSON only, no other text. Write "face" FIRST, before deciding:
{"face":"<한국어 40자 이내: 주인공 강아지의 얼굴형 — 윤곽, 주둥이 길이·폭, 눈 크기·간격. 얼굴이 안 보이면 '얼굴 안 보임'>","dogs":[<reference numbers of MAIN dogs>],"sure":[<numbers from "dogs" you are confident about>],"new_dog":true|false,"unknown_main":<number>,"fitness":true|false,"confidence":"high"|"low","rotate":0|90|180|270,"note":"<한국어 30자 이내: 판단 근거>"}
Keep "note" very short (under 30 Korean characters).
- "dogs": the known dogs properly shown in the new photo (one or several; [] if none). When a dog plausibly fits
  one or more known dogs (same breed type, coat colour, size and build), give your best guess among them using
  reference photos, body-part features and today's look, and mark it low confidence if unsure.
  (For WHITE dogs a guess that is not in "sure" is NOT sent to the owner: staff sort it by hand. So keep "sure"
  honest — never put a white dog in "sure" on generic traits alone.)
  But NEVER force a dog onto a known dog that clearly does not match: if the breed type, coat colour or pattern,
  size, build, ear or tail shape, or today's clothes clearly differ from every candidate, leave it OUT of "dogs"
  (count it in "unknown_main", or set "new_dog"). A wrong owner getting the photo is worse than an unsorted photo.
  List in "sure" only the ones you are confident about. Judge each dog separately: an unclear second dog does NOT
  make you unsure about a dog you recognize.
- "unknown_main": how many properly shown dogs match none of the known dogs.
- "fitness": true only when the main dog is doing a fitness exercise: standing or balancing on fitness equipment
  (balance disc/donut, peanut ball, wobble board, balance pads, platform/stool, cavaletti poles) usually guided by staff. Otherwise false.
- "new_dog": true if the photo has exactly one MAIN dog and you are fairly sure it is none of the
  known dogs (e.g. clearly different coat color, size or breed type), even if its face is hidden.
  Then "dogs" must be []. Do not set it when the dog could plausibly be one of the known dogs.
- "rotate": how many degrees the NEW photo must be turned CLOCKWISE to stand upright (floor/ground at the
  bottom, dogs and people the right way up). 0 if it is already upright. Phone photos are often saved
  sideways (90 or 270) or upside down (180); judge from the floor, walls, furniture, people and the dogs' bodies.
- "confidence": "high" when the clues clearly point to one dog. "low" if the dog is blurry or
  mostly hidden, or if two known dogs fit about equally for one of the dogs in the photo.`;

const refCache = new Map<string, string>();

// 흰색 계열 아이인지 (메모 → 견종 → AI 메모 순으로 털색 단서를 찾음). 유색·투톤·얼룩은 제외
const COLOR = /(흰|화이트|순백|백색|아이보리|갈색|검|블랙|붉|황갈|살구|적갈|레드|초코|초콜|회색|회갈|은회|탄|크림|트라이|삼색|블루|골드|베이지|주황|애프리콧|세이블|흑백|밤색)/;
const OTHER = /(갈색|검|블랙|붉|황갈|살구|적갈|레드|초코|초콜|회색|회갈|은회|탄|트라이|삼색|블루|골드|베이지|주황|애프리콧|세이블|흑백|밤색|투톤|무늬|얼룩|파이드)/;
const WHITE = /(흰|화이트|순백|백색|아이보리)/;
function isWhiteDog(d: { note?: string | null; breed?: string | null; tips_ai?: string | null }) {
  const parts = String(d.note ?? "").split(/[,·]/).map((x) => x.trim()).filter(Boolean);
  const c = parts.find((x) => COLOR.test(x))?.split("+")[0]; // "흰색 푸들(빵이)+은회색 푸들(뚱이)" → 흰 아이가 있으면 흰색
  if (c) return WHITE.test(c) && !OTHER.test(c);
  if (/(비숑|말티즈|말티푸|꼬똥|코똥|꼬숑)/.test(d.breed ?? "")) return true;
  return WHITE.test(String(d.tips_ai ?? "").slice(0, 40));
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

type Supa = ReturnType<typeof createClient>;

// 새 사진 넣기: 강아지 부분을 잘라 둔 사진이 있으면 그걸 크게 먼저 보여 주고(얼굴 비교용), 전체 사진도 같이 (옷·다른 아이 확인용)
async function pushNewPhoto(supa: Supa, content: Record<string, unknown>[], photo: { thumb_path: string; crop_path?: string | null }) {
  if (photo.crop_path) {
    try {
      const c = await download(supa, "photos", photo.crop_path);
      content.push({ type: "text", text: "New photo to classify — CLOSE-UP of the main dog (cut from the full-resolution photo; compare the face here):" });
      content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(c) } });
      content.push({ type: "text", text: "Same new photo, whole picture (for clothes and other dogs):" });
      content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(await download(supa, "photos", photo.thumb_path)) } });
      return;
    } catch { /* 잘라 둔 사진을 못 받으면 전체 사진만 */ }
  }
  content.push({ type: "text", text: "New photo to classify:" });
  content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(await download(supa, "photos", photo.thumb_path)) } });
}

// 응답이 길어 잘리거나 코드블록으로 감싸져도 최대한 읽어냄
function parseReply(text: string) {
  const m = text.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch { /* 아래에서 필드별로 시도 */ }
  }
  const dogs = text.match(/"dogs"\s*:\s*\[([^\]]*)\]/);
  const rot = text.match(/"rotate"\s*:\s*(\d+)/);
  const conf = text.match(/"confidence"\s*:\s*"(high|low)"/);
  const nd = text.match(/"new_dog"\s*:\s*(true|false)/);
  const um = text.match(/"unknown_main"\s*:\s*(\d+)/);
  if (!dogs) return { dogs: [], confidence: "low", note: "응답 해석 실패" };
  return {
    dogs: dogs[1].split(",").map((x) => Number(x.trim())).filter((n) => n > 0),
    confidence: conf ? conf[1] : "low",
    new_dog: nd ? nd[1] === "true" : false,
    unknown_main: um ? Number(um[1]) : 0,
    rotate: rot ? Number(rot[1]) : 0,
    note: null,
  };
}

async function download(supa: Supa, bucket: string, path: string) {
  const { data, error } = await supa.storage.from(bucket).download(path);
  if (error || !data) throw new Error(`download failed: ${bucket}/${path}`);
  return new Uint8Array(await data.arrayBuffer());
}

// ---- 2차 저장: 오늘 명단 아이로 넣거나, 그래도 없으면 명단 밖 아이인지 확인해서 '명단에 없는 아이' 칸으로
type P2Photo = { id: string; day: string; thumb_path: string; vec: unknown };
async function savePass2(supa: Supa, photo: P2Photo, ids: string[], sure: string[], note: string, onRoll: Set<string>, notDogs: string[], fitness = false) {
  if (ids.length) {
    const allSure = ids.every((id) => sure.includes(id));
    await supa.from("photos").update({
      dog_ids: ids, status: "done", confidence: allSure ? "high" : "low", pass2: true, offroster: null, fitness,
      ai_note: `2차: ${note}`.slice(0, 200), claimed_at: null,
    }).eq("id", photo.id).neq("status", "done").or("confidence.is.null,confidence.neq.manual");
    return json({ status: "done", dog_ids: ids, pass2: true });
  }
  // 명단 밖 아이 확인: 오늘 명단에 없는 등록 아이 중 지문이 가장 닮은 6마리와 비교 (확실할 때만)
  let off: { id: string; name: string; breed: string | null } | null = null;
  try {
    if (photo.vec) {
      const { data: all } = await supa.from("dogs").select("id, name, breed, note, tips, tips_ai, features, face_ai, ref_path, dog_refs(path, crop_path, created_at)")
        .eq("active", true).eq("auto", false);
      const pool = (all ?? []).filter((d) => !onRoll.has(d.id) && !notDogs.includes(d.id) && ((d.dog_refs ?? []).length || d.ref_path));
      if (pool.length) {
        const { data: top } = await supa.rpc("fp_top", { q: photo.vec, dogs: pool.map((d) => d.id), k: 6 });
        const order = (top ?? []).map((t: { dog_id: string }) => t.dog_id);
        const cand = order.map((id: string) => pool.find((d) => d.id === id)!).filter(Boolean).map((d) => {
          const refPaths = (d.dog_refs ?? []).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => r.crop_path || r.path);
          if (!refPaths.length && d.ref_path) refPaths.push(d.ref_path);
          return { ...d, paths: refPaths.slice(0, 3) };
        });
        if (cand.length) {
          await Promise.all([...new Set(cand.flatMap((d) => d.paths))].filter((k) => !refCache.has(k)).map(async (k) => {
            try { refCache.set(k, encodeBase64(await download(supa, "refs", k))); } catch { /* 건너뜀 */ }
          }));
          const content: Record<string, unknown>[] = [{ type: "text", text:
            "OFF-LIST CHECK: the dog in the new photo did not match anyone on today's attendance list. " +
            "These are registered dogs that are NOT on today's list. Is the main dog clearly one of them? " +
            "Put a dog in \"sure\" only when its own distinguishing points clearly fit (not just the same breed or colour). If none clearly fits, reply \"dogs\": [].\nCandidates:" }];
          cand.forEach((d, i) => {
            const tips = [d.tips, d.tips_ai].filter(Boolean).join(" / ");
            content.push({ type: "text", text: `[${i + 1}] ${d.name}${d.breed ? ` (${d.breed})` : ""}${d.note ? ` — ${d.note}` : ""}${d.face_ai ? ` | 얼굴형: ${d.face_ai}` : ""}${tips ? ` | 구분: ${tips}` : ""}` });
            for (const k of d.paths) { const b64 = refCache.get(k); if (b64) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } }); }
          });
          content.push({ type: "text", text: "New photo to classify:" });
          content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(await download(supa, "photos", photo.thumb_path)) } });
          const res = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
            body: JSON.stringify({ model: MODEL, max_tokens: 1500, system: SYSTEM, messages: [{ role: "user", content }] }),
          });
          if (res.status === 429 || res.status === 529 || res.status >= 500) return json({ error: "busy", retryable: true }, 503);
          if (res.ok) {
            const out = await res.json();
            const parsed = parseReply((out.content ?? []).map((c: { text?: string }) => c.text ?? "").join(""));
            const sureNums: number[] = Array.isArray(parsed.sure) ? parsed.sure.map(Number) : (parsed.confidence === "high" ? (parsed.dogs ?? []).map(Number) : []);
            const n = sureNums.find((x) => x >= 1 && x <= cand.length);
            if (n) off = { id: cand[n - 1].id, name: cand[n - 1].name, breed: cand[n - 1].breed };
          }
        }
      }
    }
  } catch (e) { console.error("offroster", String(e)); }
  await supa.from("photos").update({
    dog_ids: [], status: "review", confidence: "low", pass2: true, offroster: off?.id ?? null, claimed_at: null, fitness,
    ai_note: (off ? `명단에 없는 ${off.name}${off.breed ? ` ${off.breed}` : ""} 같아요. 오늘 왔으면 명단에 넣어 주세요` : `2차에서도 못 찾음${note ? `: ${note}` : ""}`).slice(0, 200),
  }).eq("id", photo.id).neq("status", "done").or("confidence.is.null,confidence.neq.manual");
  return json({ status: "review", offroster: off?.id ?? null, pass2: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (!ANTHROPIC_KEY) return json({ error: "ANTHROPIC_API_KEY 가 설정되지 않았어요" }, 500);

  // 서버 자동 분류(작업자)는 내부 키로, 직원 화면은 로그인으로
  let supa: Supa;
  const wk = req.headers.get("x-worker-key");
  if (wk) {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
    if (!k || k.key !== wk) return json({ error: "forbidden" }, 403);
    supa = admin;
  } else {
    supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY") || req.headers.get("apikey") || "",
      { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
    );
    const { data: { user } } = await supa.auth.getUser();
    if (!user) return json({ error: "로그인이 필요해요" }, 401);
  }

  let photoId: string;
  let recheck = false;
  let only: string[] | null = null; // 직원이 A→B로 고친 뒤, A 폴더의 다른 사진을 A·B 둘 중에서만 다시 판단
  let preview = false; // 미리보기: 어디 넣을지만 알려주고 저장하지 않음 (직원이 확인 후 넣음)
  let today = false; // 재검수: DB 대표 사진 대신 그날 직원이 확인한 사진만 기준으로 (미리보기에서만)
  let pass2 = false; // 2차(서버 작업자만): 1차에서 확실하지 않아 보류한 사진을 오늘 분류된 사진·명단·DB 기준으로 다시 넣음. 그래도 없으면 명단 밖 아이인지 확인
  try {
    ({ photo_id: photoId, recheck = false, only = null, preview = false, today = false, pass2 = false } = await req.json());
    preview = preview === true;
    pass2 = pass2 === true && !!wk && !preview;
    today = (today === true && preview) || pass2;
    if (!Array.isArray(only) || !only.length) only = null;
  } catch {
    return json({ error: "bad request" }, 400);
  }

  const { data: photo, error: pErr } = await supa
    .from("photos").select("id, day, thumb_path, crop_path, vec, practice, dog_ids, find_dogs, not_dogs, confidence, rotation_checked").eq("id", photoId).single();
  if (pErr || !photo) return json({ error: "사진을 찾을 수 없어요" }, 404);
  // 직원이 직접 확인·수정한 사진은 AI가 다시 건드리지 않음 (미리보기만 허용)
  if (photo.confidence === "manual" && !preview) return json({ unchanged: true, manual: true });
  // 방향은 여기서 정하지 않음: 분류가 끝나면 서버 작업자(auto-classify)가 4방향 비교로 따로 확인
  //  (분류하면서 대충 정한 각도는 자주 틀리고, 직원이 돌린 사진을 덮어쓸 수 있음)

  // 특정 아이만 찾기: 올릴 때 고른 아이(들)만 후보. 그 아이가 없으면 'skip'
  const find: string[] = Array.isArray(photo.find_dogs) && photo.find_dogs.length && !only && !preview ? photo.find_dogs : [];
  if (find.length) only = find;
  // 후보: 그날 담당이 지정된 강아지 + 이름 안 붙은 자동 그룹. 담당 지정이 없으면 활성 강아지 전체
  // 연습 모드(관리 탭에서 켬): 출석 명단을 무시하고 전체 아이 중 지문으로 추려서 분류
  // 학습 모드로 올린 사진은 출석 명단을 무시하고 전체 아이 중 지문으로 추려서 분류
  const practiceOn = photo.practice === true;
  const { data: assignedRaw } = await supa.from("assignments").select("dog_id").eq("day", photo.day);
  const assigned = practiceOn ? [] : assignedRaw;
  let q = supa.from("dogs").select("id, name, breed, auto, note, tips, tips_ai, features, face_ai, ref_path, parent_id, dog_refs(path, crop_path, created_at)")
    .eq("active", true).order("created_at");
  // recheck: '새 강아지' 그룹 사진을 이름 있는 아이들과만 다시 비교
  if (only) {
    q = q.in("id", only);
  } else if (assigned && assigned.length) {
    q = recheck ? q.in("id", assigned.map((a) => a.dog_id)).eq("auto", false)
      : q.or(`id.in.(${assigned.map((a) => a.dog_id).join(",")}),auto.eq.true`);
  } else if (recheck) {
    q = q.eq("auto", false);
  }
  let { data: dogs } = await q;
  // 형제견(가족): 한 이름으로 등록된 두 마리는 한 마리씩 따로 비교하고, 결과는 가족(부모) 폴더로 넣음
  const parentOf = new Map<string, string>();
  const toParent = (xs: string[]) => [...new Set(xs.map((id) => parentOf.get(id) ?? id))];
  {
    const base = (dogs ?? []).filter((d) => !d.parent_id); // 한 마리씩 등록한 아이는 가족을 통해서만 후보가 됨
    const { data: kids } = base.length
      ? await supa.from("dogs").select("id, name, breed, auto, note, tips, tips_ai, features, face_ai, ref_path, parent_id, dog_refs(path, crop_path, created_at)")
        .in("parent_id", base.map((d) => d.id)).eq("active", true)
      : { data: [] };
    const fam = new Map<string, typeof base>();
    for (const k of kids ?? []) if ((k.dog_refs ?? []).length || k.ref_path) { if (!fam.has(k.parent_id)) fam.set(k.parent_id, []); fam.get(k.parent_id)!.push(k); }
    for (const [pid, ks] of [...fam]) if (ks.length < 2) fam.delete(pid); // 두 마리 다 대표 사진이 있을 때만 나눠서 비교
    if (fam.size) {
      const pname = new Map(base.map((d) => [d.id, d.name]));
      const out = base.filter((d) => !fam.has(d.id));
      for (const [pid, ks] of fam) for (const k of ks) {
        parentOf.set(k.id, pid);
        out.push({ ...k, name: `${k.name} (${pname.get(pid)} 가족 중 한 마리)` });
      }
      dogs = out;
    }
  }
  // 직원이 '이 아이 아님'으로 뺀 아이는 이 사진의 후보에서 제외 (가족이면 그 가족 두 마리 모두)
  const notDogs: string[] = Array.isArray(photo.not_dogs) ? photo.not_dogs : [];
  if (notDogs.length) dogs = (dogs ?? []).filter((d) => !notDogs.includes(d.id) && !notDogs.includes(parentOf.get(d.id) ?? ""));
  // 학습 모드(명단 없음): 지문으로 전체 중 가장 닮은 16마리만 후보로 (흰 아이들처럼 서로 닮은 무리가 많아 넉넉히) → 아이당 대표 사진을 많이 볼 수 있어 정확해짐
  let practice = false;
  if (!only && !(assigned && assigned.length) && !recheck && photo.vec && (dogs ?? []).length > 12) {
    const { data: top } = await supa.rpc("fp_top", { q: photo.vec, dogs: (dogs ?? []).map((d) => d.id), k: 16 });
    if (top?.length) {
      const keep = new Set(top.map((t: { dog_id: string }) => t.dog_id));
      dogs = (dogs ?? []).filter((d) => keep.has(d.id));
      practice = true;
    }
  }
  // 오늘 명단에 있지만 대표 사진이 없는 아이 수 (호텔링 손님 등)
  const faceless = assigned && assigned.length
    ? (dogs ?? []).filter((d) => !(d.dog_refs ?? []).length && !d.ref_path && assigned.some((a) => a.dog_id === d.id)).length
    : 0;
  // 대표 사진이 하나라도 있는 강아지만 후보. 전체 이미지 수가 너무 많아지지 않게 강아지당 장수 조절
  const withRefs = (dogs ?? []).map((d) => {
    const paths = (d.dog_refs ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at)).map((r) => r.crop_path || r.path);
    if (!paths.length && d.ref_path) paths.push(d.ref_path);
    return { ...d, paths };
  }).filter((d) => d.paths.length);
  // ---- 재검수(today): 오늘 출석 명단(유치원 명단 DB 정보 포함) 안에서, 그날 직원이 확인한(또는 지문으로 확실한) 사진을 먼저 기준으로
  //  - 예전: 오늘 확인 사진이 있는 아이 중 '오늘 사진 지문'만으로 6마리 → 흰 아이가 많은 날 정답(예: 코코지몽)이 6마리 밖으로 밀려남,
  //    오늘 확인 사진이 없는 아이(크림·뭉치 등)는 아예 후보가 못 됨
  //  - 지금: 오늘 사진 지문 + DB 대표 사진 지문 중 더 닮은 쪽으로 8마리 × 3장 (순위는 DB 함수 fp_today_rank) (보내는 사진 24장 = 평소와 같은 비용)
  //    오늘 확인 사진이 없는 아이는 DB 대표 사진으로 대신, 유치원 명단의 견종·몸무게·나이·성별과 부위별 특징·구분·지난 실수도 함께 보냄
  if (today) {
    // 유치원 명단 DB: 휴면 아이는 (오늘 출석 명단에 없으면) 대조에서 뺌, 견종·몸무게·나이·성별은 구분 단서로
    const named = (dogs ?? []).filter((d) => !d.auto);
    const { data: kms } = named.length
      ? await supa.from("kinder_members").select("dog_id, breed, weight, gender, birthday, dormant, active").in("dog_id", toParent(named.map((d) => d.id)))
      : { data: [] };
    const km = new Map<string, { breed: string | null; weight: number | null; gender: string | null; birthday: string | null; dormant: boolean; active: boolean }>();
    for (const k of kms ?? []) if (k.dog_id && !km.has(k.dog_id)) km.set(k.dog_id, k);
    const onRoll = new Set((assigned ?? []).map((a) => a.dog_id));
    const pool0 = named.filter((d) => { const pid = parentOf.get(d.id) ?? d.id; const k = km.get(pid); return !(k?.dormant && !onRoll.has(pid)); });
    if (!pool0.length && !pass2) return json({ preview: true, dog_ids: [], sure: [], note: "비교할 아이가 없어요", rotation: 0, new_dog: false });

    // 오늘 확인한 한 마리 사진
    const { data: tp } = await supa.from("photos")
      .select("id, thumb_path, crop_path, dog_ids, confidence, ai_note").eq("day", photo.day).eq("status", "done")
      .eq("practice", photo.practice === true).in("confidence", ["manual", "high"]).neq("id", photoId)
      .order("created_at", { ascending: false }).limit(1000);
    const byDog = new Map<string, { path: string; manual: boolean; rank: number }[]>();
    for (const p of tp ?? []) {
      if ((p.dog_ids ?? []).length !== 1) continue;
      const fpSure = /^지문: (?!같은 장면)/.test(p.ai_note ?? "");
      // 2차: 1차에서 '확실'로 넣은 사진도 오늘 모습으로 씀 (1차는 확실한 것만 넣으므로)
      if (p.confidence !== "manual" && !fpSure && !(pass2 && !/^(연속 촬영|2차)/.test(p.ai_note ?? ""))) continue;
      const d = p.dog_ids[0];
      if (!byDog.has(d)) byDog.set(d, []);
      byDog.get(d)!.push({ path: p.crop_path || p.thumb_path, manual: p.confidence === "manual", rank: p.confidence === "manual" ? 2 : fpSure ? 1 : 0 });
    }
    // 지문 순위: DB 대표 사진(상위 3장 평균)과 오늘 확인 사진(상위 2장 평균) 중 더 닮은 쪽 — DB에서 한 번에 계산 (fp_today_rank, 1초 안쪽)
    //  (예전 fp_match 는 60일치 사진을 다 훑어서 사진 1장에 40초 넘게 걸렸음)
    const fpSim = new Map<string, number>();
    if (photo.vec) {
      const { data: m } = await supa.rpc("fp_today_rank", { q: photo.vec, dogs: pool0.map((d) => d.id), p_day: photo.day, p_photo: photoId });
      for (const x of m ?? []) fpSim.set(x.dog_id, Math.max(x.ref_sim ?? 0, x.today_sim ?? 0));
    }
    // 2차(꼭 한 아이로 넣음)는 닮은 아이가 빠지지 않게 후보를 넓게 (12마리 × 2장 = 같은 24장)
    // 2차는 그 아이 폴더에 오늘 이미 들어간 사진을 2장씩 보고 비교 (10마리 × 3장 = 30장)
    // 2차는 오늘 명단 전체(14마리까지)를 후보로 — 10마리로 자르면 명단 11마리인 날 한 마리(예: 회색 은돌)가 빠져서 엉뚱한 아이(꼬미)에게 들어갔음 (2026-12-05)
    const K = pass2 ? Math.max(10, Math.min(14, pool0.length)) : 8, PER = 3;
    const ranked = pool0.map((d) => ({ d, sim: fpSim.get(d.id) ?? 0 }))
      .filter((x) => byDog.has(x.d.id) || (x.d.dog_refs ?? []).length || x.d.ref_path)
      .sort((a, b) => b.sim - a.sim).slice(0, K);
    const cand = ranked.map(({ d, sim }) => {
      // 오늘 사진: 직원이 확인한 사진 먼저, 그다음 최근 순
      const ps = [...(byDog.get(d.id) ?? [])].sort((a, b) => b.rank - a.rank);
      const refPaths = (d.dog_refs ?? []).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => r.crop_path || r.path);
      if (!refPaths.length && d.ref_path) refPaths.push(d.ref_path);
      // 오늘 사진 2장 + DB 대표 사진 1장 (오늘 사진이 없으면 DB 대표 사진 3장)
      const todayPick = ps.slice(0, refPaths.length ? PER - 1 : PER).map((p) => "today:" + p.path);
      const refPick = refPaths.slice(0, PER - todayPick.length);
      return { ...d, paths: [...todayPick, ...refPick], hasToday: todayPick.length > 0, sim };
    });
    if (pass2 && !cand.length) return await savePass2(supa, photo, [], [], "", onRoll, notDogs);
    const allKeys = cand.flatMap((d) => d.paths);
    // 지난 실수 (후보 아이들 관련, 최근 4장)
    const idx = new Map(cand.map((d, i) => [d.id, i + 1]));
    const { data: les } = await supa.from("lessons").select("wrong_dog, right_dog, path, note")
      .or(`wrong_dog.in.(${cand.map((d) => d.id).join(",")}),right_dog.in.(${cand.map((d) => d.id).join(",")})`)
      .order("created_at", { ascending: false }).limit(4);
    const lessons = (les ?? []).filter((l) => l.path && (idx.has(l.wrong_dog) || idx.has(l.right_dog)));
    await Promise.all([...new Set([...allKeys, ...lessons.map((l) => l.path)])].filter((k) => !refCache.has(k)).map(async (k) => {
      try {
        refCache.set(k, encodeBase64(k.startsWith("today:") ? await download(supa, "photos", k.slice(6)) : await download(supa, "refs", k)));
      } catch { /* 건너뜀 */ }
    }));
    const age = (b: string | null) => {
      if (!b) return "";
      const mo = Math.floor((new Date(photo.day).getTime() - new Date(b).getTime()) / (30.44 * 864e5));
      return mo < 0 ? "" : mo < 24 ? `${mo}개월` : `${Math.floor(mo / 12)}살`;
    };
    const content: Record<string, unknown>[] = [{ type: "text", text:
      "RE-CHECK MODE: these are dogs on TODAY's attendance list. Photos marked (today) were taken TODAY and confirmed by staff, " +
      "so they show the same grooming, coat condition and size as the new photo; photos marked (older) are from the dog's reference album. " +
      "For WHITE dogs the FACE SHAPE (muzzle length/width, eye size and spacing, face outline) decides — compare it with each candidate's 얼굴형 note and the faces in its (today)/(older) photos; fur, nose, tail and clothes do not decide for white dogs. " +
      "Compare the WHOLE dog: face shape, eyes, muzzle, nose colour, tear stains, ears, coat colour and texture, body size and build, legs and PAWS (size, shape, fur on the feet), and TAIL (length, shape, how it is carried). " +
      "The daycare roster gives each dog's breed, weight (kg), age and sex — use weight and age to compare SIZE (a 2 kg dog vs a 7 kg dog look clearly different). " +
      "CLOTHES ARE A REAL CLUE: the (today) photos show what each dog is wearing TODAY (outfit, harness, collar, hair clip), so the same clothes in the new photo clearly support that dog. " +
      "Clothes are not the first clue, though: staff sometimes take clothes off, and some dogs wear similar clothes, so no outfit or a different outfit does NOT rule a dog out. " +
      "Decide from clothes + face + coat + paws + tail together; if the clothes match AND the body fits, be confident; if they disagree, trust the body. " +
      "An entry with '+' or two names (e.g. 코코지몽, 빵이뚱이, 비비모모) is TWO sibling dogs under one name: match it when either sibling is shown. " +
      (pass2
        ? "FINAL PASS — THIS PHOTO MUST GO TO SOMEONE: the main dog is on today's attendance list, so you MUST pick the ONE most likely dog from the candidates below, " +
          "even if you are not sure (then leave it out of \"sure\"). Never reply with an empty \"dogs\" and never use new_dog. " +
          "Put the MAIN dog FIRST in \"dogs\". NEVER list several dogs just because you cannot decide between them — choose the single best one. " +
          "Answer with exactly ONE dog in \"dogs\" — the photo goes into ONE folder only. " +
          "The (today) photos of each candidate are the photos ALREADY IN THAT DOG'S FOLDER TODAY: compare the new photo with them first " +
          "(same grooming, same clothes, same size and coat today), then with the (older) album photo. Choose the dog whose folder the new photo fits best.\nReference dogs (today's attendance):"
        : "If none truly matches, reply \"dogs\": [].\nReference dogs (today's attendance):") }];
    cand.forEach((d, i) => {
      const k = parentOf.has(d.id) ? null : km.get(d.id); // 가족은 유치원 명단 정보가 두 마리 합쳐져 있어 쓰지 않음
      const roster = k ? [k.breed, k.weight ? `${k.weight}kg` : "", age(k.birthday), k.gender === "M" ? "수컷" : k.gender === "F" ? "암컷" : ""].filter(Boolean).join(", ") : "";
      const tips = [d.tips, d.tips_ai].filter(Boolean).join(" / ");
      content.push({ type: "text", text: `[${i + 1}] ${d.name}${d.breed ? ` (${d.breed})` : ""}${d.note ? ` — ${d.note}` : ""}${roster ? ` | 유치원 명단: ${roster}` : ""}${d.face_ai ? ` | 얼굴형: ${d.face_ai}` : ""}${tips ? ` | 구분: ${tips}` : ""}` +
        `${d.features ? `\n  부위별 특징:\n  ${d.features.replace(/\n/g, "\n  ")}` : ""}` });
      for (const key of d.paths) {
        const b64 = refCache.get(key);
        if (!b64) continue;
        content.push({ type: "text", text: key.startsWith("today:") ? "(today)" : "(older)" });
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } });
      }
    });
    if (lessons.length) {
      content.push({ type: "text", text: "Past mistakes (learn from these):" });
      const nm = (id: string | null) => { if (!id) return "none of them"; const n = idx.get(id); return n ? `[${n}] ${cand[n - 1].name}` : "another dog (not a candidate)"; };
      for (const l of lessons) {
        const b64 = refCache.get(l.path); if (!b64) continue;
        content.push({ type: "text", text: (l.wrong_dog ? `Was wrongly matched to ${nm(l.wrong_dog)}; it is actually ${nm(l.right_dog)}.` : `Was missed before: this photo shows ${nm(l.right_dog)}.`) + (l.note ? ` ${l.note}` : "") });
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } });
      }
    }
    await pushNewPhoto(supa, content, photo);
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 3000, system: SYSTEM, messages: [{ role: "user", content }] }),
    });
    if (res.status === 429 || res.status === 529 || res.status >= 500) return json({ error: "busy", retryable: true }, 503);
    if (!res.ok) return json({ error: `Claude API ${res.status}` }, 500);
    const out = await res.json();
    const parsed = parseReply((out.content ?? []).map((c: { text?: string }) => c.text ?? "").join(""));
    const nums: number[] = Array.isArray(parsed.dogs) ? parsed.dogs.map(Number) : [];
    const ids = toParent([...new Set(nums.filter((n) => n >= 1 && n <= cand.length).map((n) => cand[n - 1].id))]);
    const sureNums: number[] = Array.isArray(parsed.sure) ? parsed.sure.map(Number) : (parsed.confidence === "high" ? nums : []);
    const sure = toParent([...new Set(sureNums.filter((n) => n >= 1 && n <= cand.length).map((n) => cand[n - 1].id))]);
    const rot = [0, 90, 180, 270].includes(Number(parsed.rotate)) ? Number(parsed.rotate) : 0;
    if (pass2) {
      // 2차는 한 사진을 한 아이 폴더에만 넣음 (여기저기 중복으로 넣지 않음)
      let final = ids.length ? [ids[0]] : [];
      let note2 = typeof parsed.note === "string" ? parsed.note : "";
      // 그래도 못 고르면 오늘 명단에서 지문이 가장 닮은 아이로 (모르는 아이 칸으로 보내지 않음)
      if (!final.length && cand.length) { final = toParent([cand[0].id]); note2 = `가장 닮은 아이로 넣음${note2 ? `: ${note2}` : ""}`; }
      return await savePass2(supa, photo, final, sure, note2, onRoll, notDogs, parsed.fitness === true);
    }
    return json({ preview: true, today: true, dog_ids: ids, sure, note: typeof parsed.note === "string" ? parsed.note.slice(0, 200) : null, rotation: rot, new_dog: parsed.new_dog === true });
  }
  // 한 번에 보내는 대표 사진은 최대 MAX_REF_IMAGES장 (요금이 비싸지는 길이를 넘지 않도록).
  // 강아지 수로 나눠 강아지당 최대 10장, 사진이 더 많으면 고르게 골라 다양한 각도가 들어가게 함
  // 많이 보낼수록 느려짐: 명단 확정한 날(보통 20~30마리)은 아이당 4~6장, 명단 없으면 아이당 1장
  const MAX_REF_IMAGES = 120;
  const perDog = Math.max(1, Math.min(find.length ? 12 : 6, Math.floor(MAX_REF_IMAGES / Math.max(1, withRefs.length))));
  const spread = (arr: string[], k: number) =>
    arr.length <= k ? arr : Array.from({ length: k }, (_, i) => arr[Math.floor((i * arr.length) / k)]);
  // 직원이 고쳐 준 최근 사진(-learn-)은 꼭 포함: 가장 최근 2장 + 나머지에서 고르게
  const pickRefs = (arr: string[], k: number) => {
    if (arr.length <= k || k < 3) return spread(arr, k);
    return [...spread(arr.slice(0, -2), k - 2), ...arr.slice(-2)];
  };
  let refs = withRefs.map((d) => ({ ...d, paths: pickRefs(d.paths, perDog) }));

  // ---- 지문(이미지 특징값) 먼저: 확실하면 AI 없이 바로 분류, 애매하면 후보를 AI에게 힌트로
  let fpHint = "";
  let fpRank: { dog_id: string; sim: number }[] = [];
  if (photo.vec && !recheck && !only && !find.length) {
    const { data: st } = await supa.from("app_settings").select("value").eq("name", "fp").maybeSingle();
    // dog2/margin2: 조금 덜 닮았어도 2등과 차이가 크게 나면 그 아이 (쿠키 포메처럼 생김새가 뚜렷한 아이)
    const cfg = { enabled: true, twin: 0.95, dog: 0.86, margin: 0.07, min_n: 2, dog2: 0.78, margin2: 0.15, ...(st?.value ?? {}) };
    if (cfg.enabled) {
      const named = refs.filter((d) => !d.auto);
      const finish = async (ids0: string[], note: string) => {
        const ids = toParent(ids0);
        if (preview) return json({ preview: true, dog_ids: ids, sure: ids, note, rotation: null, by: "fingerprint" });
        await supa.from("photos").update({ dog_ids: ids, status: "done", confidence: "high", ai_note: note, claimed_at: null }).eq("id", photoId).or("confidence.is.null,confidence.neq.manual");
        return json({ status: "done", dog_ids: ids, by: "fingerprint" });
      };
      // 1) 오늘 이미 분류된 거의 같은 장면 사진
      const { data: tw } = await supa.rpc("fp_twin", { q: photo.vec, p_day: photo.day, p_photo: photoId });
      const t = tw?.[0];
      if (t && t.sim >= cfg.twin && t.dog_ids.every((id: string) => refs.some((d) => d.id === id || parentOf.get(d.id) === id))) {
        return await finish(t.dog_ids, `지문: 같은 장면 사진과 일치 (${t.sim.toFixed(2)})`);
      }
      // 2) 아이별 지문
      if (named.length) {
        const { data: m } = await supa.rpc("fp_match", { q: photo.vec, dogs: named.map((d) => d.id), p_day: photo.day, p_photo: photoId });
        const top = m?.[0], second = m?.[1];
        const nameOf = (id: string) => { const d = named.find((x) => x.id === id); return d ? `${d.name}${d.breed ? `(${d.breed})` : ""}` : "?"; };
        const gap = second ? top.sim - second.sim : 1;
        // 흰 아이는 지문(배경까지 섞인 값)만으로 확정하지 않고 꼭 AI가 얼굴을 보고 정함
        const topDog = named.find((x) => x.id === top?.dog_id);
        if (top && topDog && !isWhiteDog(topDog) && top.n >= cfg.min_n && ((top.sim >= cfg.dog && gap >= cfg.margin) || (top.sim >= cfg.dog2 && gap >= cfg.margin2))) {
          return await finish([top.dog_id], `지문: ${nameOf(top.dog_id)} (${top.sim.toFixed(2)})`);
        }
        fpRank = m ?? [];
      }
    }
  }
  // ---- 비용 줄이기: 명단 아이가 많으면 지문이 가장 비슷한 6마리만 AI에게 보여 줌 (아이당 대표 사진 4장)
  //  (fp_match 가 5마리만 돌려줘서 그동안 실제로는 5마리였음 → 6마리로. 대표 사진은 20장→24장으로 비용 거의 그대로)
  const FP_K = 6;
  let narrowed = false;
  const namedCount = refs.filter((d) => !d.auto).length;
  if (fpRank.length && namedCount > FP_K) {
    const keep = new Set(fpRank.slice(0, FP_K).map((x) => x.dog_id));
    refs = withRefs.filter((d) => keep.has(d.id)).map((d) => ({ ...d, paths: pickRefs(d.paths, 4) }));
    narrowed = true;
  }
  if (fpRank.length) {
    const nameOf2 = (id: string) => { const d = refs.find((x) => x.id === id); return d ? `${d.name}${d.breed ? `(${d.breed})` : ""}` : "?"; };
    fpHint = `Visual fingerprint similarity (a hint only; check with your own eyes): ` +
      fpRank.slice(0, 3).filter((x) => refs.some((d) => d.id === x.dog_id))
        .map((x) => `[${refs.findIndex((d) => d.id === x.dog_id) + 1}] ${nameOf2(x.dog_id)} ${x.sim.toFixed(2)}`).join(", ");
  }

  // 대표 사진을 한꺼번에(16장씩 동시에) 미리 불러옴. 한 장씩 받으면 사진 1장 분류에 1분 넘게 걸림
  const needPaths = [...new Set(refs.flatMap((d) => d.paths))].filter((p) => !refCache.has(p));
  for (let i = 0; i < needPaths.length; i += 16) {
    await Promise.all(needPaths.slice(i, i + 16).map(async (path) => {
      try { refCache.set(path, encodeBase64(await download(supa, "refs", path))); } catch { /* 없는 파일은 건너뜀 */ }
    }));
  }

  try {
    const content: Record<string, unknown>[] = [];
    if (refs.length) {
      content.push({ type: "text", text: "Reference dogs:" });
      for (let i = 0; i < refs.length; i++) {
        const d = refs[i];
        const tips = [d.tips, d.tips_ai].filter(Boolean).join(" / ");
        content.push({ type: "text", text: `[${i + 1}] ${d.name}${d.breed ? ` (${d.breed})` : ""}${d.note ? ` — ${d.note}` : ""}${d.face_ai ? ` | 얼굴형: ${d.face_ai}` : ""}${tips ? ` | 구분: ${tips}` : ""}${d.paths.length > 1 ? ` (${d.paths.length} photos)` : ""}${d.features ? `\n  부위별 특징:\n  ${d.features.replace(/\n/g, "\n  ")}` : ""}` });
        for (const path of d.paths) {
          const b64 = refCache.get(path);
          if (b64) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } });
        }
      }
      content[content.length - 1].cache_control = { type: "ephemeral" };
    } else {
      content.push({ type: "text", text: "Reference dogs: none yet." });
    }
    // 지난 실수 (직원이 고쳐 준 사진): 오늘 후보와 관련된 것만 최근 순 10장
    if (refs.length) {
      const idx = new Map(refs.map((d, i) => [d.id, i + 1]));
      const ids = refs.map((d) => d.id);
      const { data: les } = await supa.from("lessons").select("wrong_dog, right_dog, path, note")
        .or(`wrong_dog.in.(${ids.join(",")}),right_dog.in.(${ids.join(",")})`)
        .order("created_at", { ascending: false }).limit(narrowed ? 6 : 16);
      const usable = (les ?? []).filter((l) => idx.has(l.wrong_dog) || idx.has(l.right_dog));
      if (usable.length) {
        await Promise.all(usable.filter((l) => !refCache.has(l.path)).map(async (l) => {
          try { refCache.set(l.path, encodeBase64(await download(supa, "refs", l.path))); } catch { /* 건너뜀 */ }
        }));
        content.push({ type: "text", text: "Past mistakes (learn from these):" });
        const nm = (id: string | null) => {
          if (!id) return "none of them";
          const n = idx.get(id);
          return n ? `[${n}] ${refs[n - 1].name}${refs[n - 1].breed ? ` (${refs[n - 1].breed})` : ""}` : "another dog (not here today)";
        };
        for (const l of usable) {
          const b64 = refCache.get(l.path);
          if (!b64) continue;
          const what = l.wrong_dog
            ? `Was wrongly matched to ${nm(l.wrong_dog)}; it is actually ${nm(l.right_dog)}.`
            : `Was missed before: this photo shows ${nm(l.right_dog)}.`;
          content.push({ type: "text", text: `${what}${l.note ? ` ${l.note}` : ""}` });
          content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } });
        }
      }
    }
    if (find.length) {
      content.push({ type: "text", text: `Note: staff only want photos of ${refs.map((d) => d.name).join(", ")} from this batch. ` +
        "Answer only whether these dog(s) are properly shown in the new photo. Most photos will show other dogs: then reply \"dogs\": []. " +
        "Here, be stricter than usual: list a dog only when its coat, body and distinguishing points really fit; " +
        "if unsure, leave it out. Do not use new_dog." });
    } else if (only) {
      content.push({ type: "text", text: "Note: staff just found that one photo filed under one of these two dogs was actually the other. " +
        "These two dogs are easy to confuse. Look very carefully at the distinguishing points and today's look, and decide which of the two is in the new photo." });
    }
    if (narrowed) {
      content.push({ type: "text", text: "Note: these candidates are the dogs here today that look most similar by visual fingerprint. " +
        "The right dog is almost always among them, but if none truly matches, leave it out (unknown_main / new_dog) instead of forcing it." });
    }
    if (practice) {
      content.push({ type: "text", text: "Note: no attendance list today. These candidates were pre-selected by visual similarity " +
        "from ALL registered dogs, so the right dog is usually among them, but not always: if none truly matches, use new_dog / unknown_main." });
    }
    if (faceless) {
      content.push({ type: "text", text: `Note: ${faceless} dog(s) here today have NO reference photos yet (e.g. hotel guests). ` +
        "So unfamiliar dogs are expected: if a dog does not clearly match a known dog, treat it as unknown " +
        "(new_dog / unknown_main) instead of forcing it onto a similar-looking known dog." });
    }

    // 오늘 모습: 오늘 이미 분류된 사진 중 강아지별 가장 최근 1장 (옷·미용 상태가 그날 그대로라 큰 단서)
    if (refs.length) {
      const { data: today } = await supa.from("photos")
        .select("id, thumb_path, crop_path, dog_ids, confidence, ai_note").eq("day", photo.day).eq("status", "done").eq("practice", photo.practice === true)
        .in("confidence", ["manual", "high"])
        .neq("id", photoId).order("created_at", { ascending: false }).limit(400);
      // 믿을 수 있는 사진만 '오늘 모습'으로: 직원이 확인한 사진 > 지문으로 확실히 맞힌 사진
      //  (AI가 잘못 넣은 사진이 '오늘 모습'이 되면 같은 옷 입은 다른 흰 아이들이 줄줄이 그 아이로 들어갔음)
      const latest = new Map<string, string>();
      const fpLook = new Map<string, string>();
      for (const p of today ?? []) {
        if (p.dog_ids.length !== 1) continue; // 한 마리만 나온 사진만 써야 헷갈리지 않음
        const d = p.dog_ids[0];
        if (p.confidence === "manual") { if (!latest.has(d)) latest.set(d, p.crop_path || p.thumb_path); }
        else if (/^지문: (?!같은 장면)/.test(p.ai_note ?? "") && !fpLook.has(d)) fpLook.set(d, p.crop_path || p.thumb_path);
      }
      for (const [d, path] of fpLook) if (!latest.has(d)) latest.set(d, path);
      const looks = refs.map((d, i) => ({ n: i + 1, name: `${d.name}${d.breed ? ` (${d.breed})` : ""}`, path: latest.get(d.id) })).filter((x) => x.path);
      if (looks.length) {
        content.push({ type: "text", text: "Today's look (same dogs, photographed today):" });
        await Promise.all(looks.filter((x) => !refCache.has("today:" + x.path)).map(async (x) => {
          try { refCache.set("today:" + x.path, encodeBase64(await download(supa, "photos", x.path!))); } catch { /* 건너뜀 */ }
        }));
        for (const x of looks) {
          const b64 = refCache.get("today:" + x.path);
          if (!b64) continue;
          content.push({ type: "text", text: `[${x.n}] ${x.name} — today` });
          content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } });
        }
      }
    }

    if (fpHint) content.push({ type: "text", text: fpHint });
    await pushNewPhoto(supa, content, photo);

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": ANTHROPIC_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 3000,
        system: SYSTEM,
        messages: [{ role: "user", content }],
      }),
    });

    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      if (preview) return json({ error: "busy", retryable: true }, 503);
      await supa.from("photos").update({ status: "pending", claimed_at: null }).eq("id", photoId).eq("status", "working");
      return json({ error: "busy", retryable: true }, 503);
    }
    if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);

    const out = await res.json();
    const text: string = (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
    const parsed = parseReply(text);
    const note = typeof parsed.note === "string" ? parsed.note.slice(0, 200) : null;

    const nums: number[] = Array.isArray(parsed.dogs) ? parsed.dogs.map(Number) : [];
    let ids = [...new Set(nums.filter((n) => n >= 1 && n <= refs.length).map((n) => refs[n - 1].id))];
    // 아이별로 판단: 확신한 아이가 다 맞으면 끝. 다른 아이가 애매해도 확신한 아이 사진은 보냄
    const sureNums: number[] = Array.isArray(parsed.sure) ? parsed.sure.map(Number) : (parsed.confidence === "high" ? nums : []);
    const sureIds = new Set(sureNums.filter((n) => n >= 1 && n <= refs.length).map((n) => refs[n - 1].id));
    // 흰 아이는 AI가 확신하지 못하면 넣지 않음 → '모르는 아이' 칸으로 (흰 비숑들이 빵이뚱이·뭉치 등으로 몰려 들어가던 문제)
    //  미리보기·A/B 재확인·특정 아이 찾기는 직원이 바로 보는 곳이라 그대로 둠
    let dropped: string[] = [];
    if (!preview && !only && !find.length) {
      // 1차는 확실한 아이만 넣고, 확실하지 않은 아이는 2차(오늘 분류된 사진 기준)로 넘김
      const drop = ids.filter((id) => !sureIds.has(id) && (() => { const d = refs.find((x) => x.id === id); return !!d && !d.auto; })());
      if (drop.length) {
        dropped = drop.map((id) => refs.find((x) => x.id === id)!.name);
        ids = ids.filter((id) => !drop.includes(id));
      }
    }
    // 형제견은 가족(부모) 폴더로
    if (parentOf.size) { ids = toParent(ids); for (const id of [...sureIds]) { const p = parentOf.get(id); if (p) { sureIds.delete(id); sureIds.add(p); } } }
    // 닮은 후보가 있으면 가장 닮은 아이에게 넣고(확신 못 하면 confidence low → '확인' 표시), 명확히 아닌 아이에게는 넣지 않음
    const status = ids.length ? "done" : "review";
    const allSure = ids.length > 0 && ids.every((id) => sureIds.has(id));
    if (preview) {
      const rot = [0, 90, 180, 270].includes(Number(parsed.rotate)) ? Number(parsed.rotate) : 0;
      return json({ preview: true, dog_ids: ids, sure: [...sureIds], note, rotation: rot, new_dog: parsed.new_dog === true });
    }
    if (recheck && !ids.length) return json({ unchanged: true });
    if (find.length) {
      await supa.from("photos").update({
        dog_ids: ids, status: ids.length ? "done" : "skip",
        confidence: ids.length ? (allSure ? "high" : "low") : "high",
        ai_note: ids.length ? note : `찾는 아이 아님${note ? `: ${note}` : ""}`.slice(0, 200), claimed_at: null,
      }).eq("id", photoId).or("confidence.is.null,confidence.neq.manual");
      return json({ status: ids.length ? "done" : "skip", dog_ids: ids });
    }
    if (only) {
      // 이 사진의 다른 아이들은 그대로 두고, A/B 자리만 다시 정함
      if (!ids.length) return json({ unchanged: true });
      const keepOthers = (photo.dog_ids ?? []).filter((x: string) => !only!.includes(x));
      const finalIds = [...new Set([...keepOthers, ...ids])];
      await supa.from("photos").update({
        dog_ids: finalIds, status: "done", confidence: allSure ? "high" : "low",
        ai_note: `직원 수정 후 다시 확인: ${note ?? ""}`.slice(0, 200), claimed_at: null,
      }).eq("id", photoId).or("confidence.is.null,confidence.neq.manual");
      return json({ status: "done", dog_ids: finalIds, changed: finalIds.join() !== (photo.dog_ids ?? []).join() });
    }

    // 처음 보는 강아지: 새 그룹을 만들지 않고 '모르는 아이' 사진으로 둠 (화면에서 비슷한 사진끼리 묶어 보여줌)
    const isNew = !recheck && !ids.length && parsed.new_dog === true;

    const dropNote = dropped.length ? `1차 보류(후보: ${dropped.join(", ")})${note ? ` ${note}` : ""}` : null;
    await supa.from("photos").update({
      pass2: false, offroster: null, fitness: parsed.fitness === true,
      dog_ids: ids,
      confidence: allSure ? "high" : "low",
      ai_note: (isNew ? `처음 보는 아이${note ? `: ${note}` : ""}` : (dropNote ?? note ?? "")).slice(0, 200) || null,
      status,
      claimed_at: null,
    }).eq("id", photoId).or("confidence.is.null,confidence.neq.manual");

    return json({ status, dog_ids: ids });
  } catch (e) {
    if (!preview && !recheck && (!only || find.length)) await supa.from("photos").update({ status: "error", ai_note: String(e).slice(0, 200) }).eq("id", photoId);
    return json({ error: String(e) }, 500);
  }
});
