// 관리용 임시 보기: 잘라 둔 사진이 강아지를 제대로 잡았는지 원본 옆에 나란히 보여 줌 (import_tokens 토큰 필요)
// GET ?t=<token>&n=8
import { createClient } from "jsr:@supabase/supabase-js@2";
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const tok = u.searchParams.get("t") ?? "";
  const { data: ok } = tok
    ? await admin.from("import_tokens").select("token").eq("token", tok).gt("expires_at", new Date().toISOString()).maybeSingle()
    : { data: null };
  if (!ok) return new Response("forbidden", { status: 403 });
  const n = Math.min(12, Number(u.searchParams.get("n")) || 8);
  const { data: ps } = await admin.from("photos").select("thumb_path, crop_path").not("crop_path", "is", null).neq("crop_path", "").limit(n);
  const { data: rs } = await admin.from("dog_refs").select("path, crop_path").not("crop_path", "is", null).neq("crop_path", "").limit(n);
  const pairs = [
    ...(ps ?? []).map((p) => ({ b: "photos", o: p.thumb_path, c: p.crop_path })),
    ...(rs ?? []).map((r) => ({ b: "refs", o: r.path, c: r.crop_path })),
  ];
  const H = 200, G = 6, Wc = 520;
  const sheet = new Image(Wc * 2 + G * 3, pairs.length * (H + G) + G).fill(0xffffffff);
  const load = async (b: string, p: string) => {
    const { data } = await admin.storage.from(b).download(p);
    if (!data) return null;
    const im = await Image.decode(new Uint8Array(await data.arrayBuffer()));
    const s = H / im.height;
    im.resize(Math.min(Wc, Math.round(im.width * s)), H);
    return im;
  };
  for (const [i, p] of pairs.entries()) {
    try {
      const [o, c] = await Promise.all([load(p.b, p.o), load(p.b, p.c)]);
      if (o) sheet.composite(o, G, G + i * (H + G));
      if (c) sheet.composite(c, G * 2 + Wc, G + i * (H + G));
    } catch { /* 건너뜀 */ }
  }
  return new Response(await sheet.encodeJPEG(80), { headers: { "Content-Type": "image/jpeg" } });
});
