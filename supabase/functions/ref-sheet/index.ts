// 관리용 임시 보기: 한 아이의 DB 대표 사진을 한 장의 모음 이미지(5열, 오래된 순)로 보여 줌 (import_tokens 의 토큰이 맞아야만)
// GET ?t=<token>&dog=<dog id>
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
  const { data: d } = await admin.from("dogs").select("name, dog_refs(path, created_at)").eq("id", u.searchParams.get("dog") ?? "").single();
  if (!d) return new Response("no dog", { status: 404 });
  const refs = (d.dog_refs ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(0, 25);
  const T = 220, G = 6, C = 5, R = Math.ceil(refs.length / C);
  const sheet = new Image(C * (T + G) + G, R * (T + G) + G).fill(0xffffffff);
  await Promise.all(refs.map(async (r, i) => {
    try {
      const { data } = await admin.storage.from("refs").download(r.path);
      if (!data) return;
      const im = await Image.decode(new Uint8Array(await data.arrayBuffer()));
      const s = Math.max(T / im.width, T / im.height);
      im.resize(Math.round(im.width * s), Math.round(im.height * s));
      const c = im.crop(Math.floor((im.width - T) / 2), Math.floor((im.height - T) / 2), T, T);
      sheet.composite(c, G + (i % C) * (T + G), G + Math.floor(i / C) * (T + G));
    } catch { /* 건너뜀 */ }
  }));
  return new Response(await sheet.encodeJPEG(80), { headers: { "Content-Type": "image/jpeg" } });
});
