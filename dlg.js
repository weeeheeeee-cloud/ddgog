// 브라우저 기본 알림창(alert·confirm·prompt) 대신 쓰는 앱 안 창.
// 기본 알림창은 폰에서 맨 위에 사이트 주소가 떠서, 앱 화면 안에서 묻도록 바꿨어요.
// 메시지에 "1. 이름" 같은 번호 줄이 두 줄 이상 있으면 번호를 버튼으로 보여 줘요.
const css = `
.dlg-back{position:fixed;inset:0;z-index:2147483000;background:rgba(15,27,45,.45);display:flex;align-items:center;justify-content:center;padding:18px}
.dlg{width:min(420px,100%);max-height:calc(100vh - 36px);display:flex;flex-direction:column;background:#fff;color:#1d2430;border-radius:18px;
  box-shadow:0 24px 60px rgba(0,0,0,.3);overflow:hidden;font:15px/1.5 "Pretendard",-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif}
.dlg-bd{padding:20px 18px 6px;overflow:auto}
.dlg-msg{white-space:pre-wrap;word-break:keep-all}
.dlg-opts{display:flex;flex-direction:column;gap:8px;margin-top:12px}
.dlg-opt{text-align:left;border:1px solid #e5e1d8;background:#f0ede6;border-radius:12px;padding:11px 13px;font:inherit;color:inherit;cursor:pointer}
.dlg-opt b{color:#003B89;margin-right:8px}
.dlg-opt:active{background:#e5e1d8}
.dlg-in{width:100%;box-sizing:border-box;margin-top:12px;padding:11px 12px;border:1px solid #d9dee7;border-radius:12px;font:inherit}
.dlg-ft{display:flex;gap:8px;justify-content:flex-end;padding:12px 18px 16px}
.dlg-ft button{border:0;border-radius:12px;padding:10px 18px;font:inherit;font-weight:700;cursor:pointer}
.dlg-ok{background:#003B89;color:#fff}
.dlg-no{background:transparent;border:1px solid #e5e1d8 !important;color:#1d2430}`;

let styled = false;
function open({ msg, mode, def = "" }) {
  if (!styled) { const s = document.createElement("style"); s.textContent = css; document.head.append(s); styled = true; }
  return new Promise((resolve) => {
    const lines = String(msg ?? "").split("\n");
    const opts = mode === "prompt" ? lines.map((l) => l.match(/^\s*(\d+)\.\s+(.+)$/)).filter(Boolean) : [];
    const useOpts = opts.length >= 2;
    const text = useOpts ? lines.filter((l) => !/^\s*\d+\.\s+/.test(l)).join("\n").trim() : String(msg ?? "");
    const back = document.createElement("div");
    back.className = "dlg-back";
    const box = document.createElement("div");
    box.className = "dlg";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    const bd = document.createElement("div");
    bd.className = "dlg-bd";
    const p = document.createElement("div");
    p.className = "dlg-msg";
    p.textContent = text;
    bd.append(p);
    let input = null;
    const done = (v) => { back.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
    if (useOpts) {
      const wrap = document.createElement("div");
      wrap.className = "dlg-opts";
      for (const m of opts) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "dlg-opt";
        const n = document.createElement("b");
        n.textContent = m[1];
        b.append(n, document.createTextNode(m[2]));
        b.addEventListener("click", () => done(m[1]));
        wrap.append(b);
      }
      bd.append(wrap);
    } else if (mode === "prompt") {
      input = document.createElement("input");
      input.className = "dlg-in";
      input.value = def ?? "";
      bd.append(input);
    }
    const ft = document.createElement("div");
    ft.className = "dlg-ft";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "dlg-no";
    no.textContent = "취소";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "dlg-ok";
    ok.textContent = "확인";
    const cancelVal = mode === "confirm" ? false : mode === "prompt" ? null : undefined;
    no.addEventListener("click", () => done(cancelVal));
    ok.addEventListener("click", () => done(mode === "confirm" ? true : mode === "prompt" ? (input ? input.value : null) : undefined));
    if (mode !== "alert") ft.append(no);
    if (!useOpts) ft.append(ok);
    box.append(bd, ft);
    back.append(box);
    back.addEventListener("click", (e) => { if (e.target === back && mode !== "alert") done(cancelVal); });
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); done(cancelVal); }
      else if (e.key === "Enter" && !useOpts && !e.isComposing) { e.preventDefault(); ok.click(); }
    }
    document.addEventListener("keydown", onKey, true);
    document.body.append(back);
    setTimeout(() => (input || (useOpts ? null : ok))?.focus(), 30);
  });
}

export const uiAlert = (msg) => open({ msg, mode: "alert" });
export const uiConfirm = (msg) => open({ msg, mode: "confirm" });
export const uiPrompt = (msg, def = "") => open({ msg, mode: "prompt", def });
Object.assign(window, { uiAlert, uiConfirm, uiPrompt });
