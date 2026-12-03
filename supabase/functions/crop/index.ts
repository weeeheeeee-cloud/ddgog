// 강아지 부분만 크게 잘라 두기 (흰 아이처럼 얼굴로 구분해야 하는 아이들을 위해)
//  - 사진: 원본(1600px)에서 주인공 강아지 부분을 잘라 photos 버킷 crop/<id>.jpg 에 저장 → photos.crop_path
//  - 대표 사진: refs 버킷 crop/<path> 에 저장 → dog_refs.crop_path
//  강아지 위치는 가벼운 AI(Haiku)에게 작은 사진 한 장으로 물어봄 (아주 적은 비용). 못 찾으면 crop_path = '' (원래 사진 그대로 씀)
// 호출: 내부 작업자 키로 POST { "photo_id": "..." }  또는  { "refs": 40 }  (대표 사진 중 아직 안 자른 것 N장)
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("CROP_MODEL") ?? "claude-haiku-5-5";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const SYSTEM = `Find the MAIN dog in a photo from a dog daycare: the dog the photo was taken of (biggest, in focus, nearest the centre).
Give its bounding box around the WHOLE dog including head, ears and fluffy fur, in PIXELS of the image you are given
(x from the left edge, y from the top edge). A close-up where the dog fills the picture still gets a box.
Reply with JSON only: {"box":[left,top,right,bottom]} or {"box":null} only if there is no dog at all.`;

// deno-lint-ignore no-explicit-any
type Supa = any;

let lastText = "";
async function findBox(img: Image): Promise<number[] | null> {
  const sc = Math.min(1, 512 / Math.max(img.width, img.height));
  const small = sc < 1 ? img.clone().resize(Math.round(img.width * sc), Math.round(img.height * sc)) : img;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 100, system: SYSTEM, messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: encodeBase64(await small.encodeJPEG(80)) } },
      { type: "text", text: `The image is ${small.width}x${small.height} pixels. Main dog box?` },
    ] }] }),
  });
  if (!res.ok) throw new Error(`box ${res.status}`);
  const out = await res.json();
  const text: string = (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  const m = text.match(/\{[\s\S]*\}/);
  const j = m ? JSON.parse(m[0]) : {};
  const b = Array.isArray(j.box) ? j.box.map(Number) : null;
  if (!b || b.length !== 4 || b.some((x: number) => !isFinite(x))) { lastText = text.slice(0, 120); return null; }
  // 작은 사진의 픽셀 좌표 → 0~1000
  const [x0, x1] = [b[0], b[2]].map((x: number) => Math.max(0, Math.min(1000, x / small.width * 1000)));
  const [y0, y1] = [b[1], b[3]].map((y: number) => Math.max(0, Math.min(1000, y / small.height * 1000)));
  if (x1 - x0 < 30 || y1 - y0 < 30) return null;
  return [x0, y0, x1, y1];
}

// 상자 둘레로 여유를 두고 정사각형에 가깝게 잘라 긴 변 768px 이하로
function cropBox(img: Image, box: number[]): Image | null {
  const W = img.width, H = img.height;
  if ((box[2] - box[0]) * (box[3] - box[1]) > 1000 * 1000 * 0.6) return null; // 강아지가 이미 사진 대부분이면 자를 필요 없음
  let x0 = box[0] / 1000 * W, y0 = box[1] / 1000 * H, x1 = box[2] / 1000 * W, y1 = box[3] / 1000 * H;
  const pw = (x1 - x0) * 0.12, ph = (y1 - y0) * 0.12;
  x0 -= pw; x1 += pw; y0 -= ph; y1 += ph;
  let w = x1 - x0, h = y1 - y0;
  if (w < h * 0.75) { const d = h * 0.75 - w; x0 -= d / 2; w = h * 0.75; }
  if (h < w * 0.75) { const d = w * 0.75 - h; y0 -= d / 2; h = w * 0.75; }
  x0 = Math.max(0, Math.min(W - 1, x0)); y0 = Math.max(0, Math.min(H - 1, y0));
  w = Math.min(W - x0, w); h = Math.min(H - y0, h);
  const c = img.clone().crop(Math.round(x0), Math.round(y0), Math.round(w), Math.round(h));
  const sc = Math.min(1, 768 / Math.max(c.width, c.height));
  return sc < 1 ? c.resize(Math.round(c.width * sc), Math.round(c.height * sc)) : c;
}

const dbg: unknown[] = [];
async function cropOne(admin: Supa, bucket: string, src: string, dest: string): Promise<string> {
  const { data } = await admin.storage.from(bucket).download(src);
  if (!data) return "";
  const img = await Image.decode(new Uint8Array(await data.arrayBuffer()));
  const box = await findBox(img);
  dbg.push({ src, w: img.width, h: img.height, box, t: box ? undefined : lastText });
  if (!box) return "";
  const c = cropBox(img, box);
  if (!c) return "";
  const up = await admin.storage.from(bucket).upload(dest, await c.encodeJPEG(85), { contentType: "image/jpeg", upsert: true });
  if (up.error) dbg.push({ src, upErr: up.error.message });
  return up.error ? "" : dest;
}

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: k } = await admin.from("internal_keys").select("key").eq("name", "worker").single();
  if (!k || req.headers.get("x-worker-key") !== k.key) return json({ error: "forbidden" }, 403);
  const body = await req.json().catch(() => ({}));

  if (body.photo_id) {
    const { data: p } = await admin.from("photos").select("id, path, thumb_path, crop_path").eq("id", body.photo_id).single();
    if (!p) return json({ error: "no photo" }, 404);
    if (p.crop_path !== null && !body.force) return json({ crop_path: p.crop_path });
    let cp = "";
    try { cp = await cropOne(admin, "photos", p.path || p.thumb_path, `crop/${p.id}.jpg`); } catch (e) { console.error("crop", String(e)); return json({ error: String(e) }, 500); }
    await admin.from("photos").update({ crop_path: cp }).eq("id", p.id);
    return json({ crop_path: cp });
  }

  const n = Math.min(80, Number(body.refs) || 40);
  const { data: refs } = await admin.from("dog_refs").select("id, path").is("crop_path", null).limit(n);
  const list = refs ?? [];
  let done = 0, none = 0, failed = 0, i = 0;
  const started = Date.now();
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, async () => {
    while (i < list.length && Date.now() - started < 100_000) {
      const r = list[i++];
      try {
        const cp = await cropOne(admin, "refs", r.path, `crop/${r.path}`);
        await admin.from("dog_refs").update({ crop_path: cp }).eq("id", r.id);
        if (cp) done++; else none++;
      } catch (e) { failed++; console.error("ref crop", r.id, String(e)); }
    }
  }));
  const { count: left } = await admin.from("dog_refs").select("id", { count: "exact", head: true }).is("crop_path", null);
  return json({ done, none, failed, left, dbg: body.debug ? dbg.splice(0) : undefined });
});
