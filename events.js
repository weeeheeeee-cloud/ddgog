// 이벤트 참석 탭 (보호자는 ev.html?k=이벤트열쇠 링크에서 참석/불참·인원을 고르고, 선생님은 여기서 목록 확인)
// app.js 가 이벤트 탭을 열 때 renderEvents(ctx) 로 부름

let C = null; // { sb, toast, esc, owner, root }
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const dateLabel = (d) => { const t = new Date(d + "T00:00:00Z"); return `${t.getUTCMonth() + 1}월 ${t.getUTCDate()}일 (${DOW[t.getUTCDay()]})`; };
const fmtPhone = (s) => { const d = String(s || "").replace(/\D/g, ""); return d.length === 11 ? `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}` : d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : d; };
const when = (ts) => { const k = new Date(Date.parse(ts) + 9 * 3600e3).toISOString(); return `${+k.slice(5, 7)}/${+k.slice(8, 10)} ${k.slice(11, 16)}`; };
const linkOf = (t) => `${location.origin}${location.pathname.replace(/[^/]*$/, "")}ev.html?k=${t}`;

// 응답 하나 → 강아지 한 마리씩 { name, breed, kg, phone }
const dogsOf = (r) => r.dog_names.split(",").map((s) => s.trim()).filter(Boolean)
  .map((name) => ({ name, breed: r.breeds?.[name] || "-", kg: r.weights?.[name] != null ? `${r.weights[name]}kg` : "-", phone: r.phone }));

const es = { events: [], cur: null, rsvps: [] };

const CSS = `
.ev-pick { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:12px; }
.ev-pick button.ev-chip { border:1px solid var(--line); background:#fff; border-radius:999px; padding:8px 14px; font:inherit; font-weight:700; cursor:pointer; color:var(--ink); }
.ev-pick button.ev-chip.on { background:var(--navy); border-color:var(--navy); color:#fff; }
.ev-pick button.ev-chip small { opacity:.7; font-weight:600; margin-left:4px; }
.ev-head { display:flex; gap:12px; align-items:flex-start; flex-wrap:wrap; }
.ev-head h2 { margin:0; font-size:22px; color:var(--navy); letter-spacing:-.02em; }
.ev-head .when { display:inline-block; margin-top:6px; background:var(--yellow, #FCCC00); color:var(--navy); font-weight:800; border-radius:999px; padding:4px 12px; font-size:14px; }
.ev-head .note { margin:8px 0 0; white-space:pre-wrap; color:var(--muted); font-size:14px; }
.ev-head .acts { display:flex; gap:6px; flex-wrap:wrap; margin-left:auto; }
.ev-stats { display:grid; grid-template-columns:repeat(4, 1fr); gap:8px; margin:16px 0 4px; }
.ev-stats div { background:var(--bg); border-radius:14px; padding:10px 8px; text-align:center; }
.ev-stats b { display:block; font-size:26px; font-weight:900; color:var(--navy); line-height:1.15; }
.ev-stats small { color:var(--muted); font-weight:700; font-size:12.5px; }
.ev-stats .yes b { color:#15803d; } .ev-stats .no b { color:#6b7280; }
.ev-closed { display:inline-block; margin-left:8px; font-size:12px; font-weight:800; background:#fde8e6; color:#b91c1c; border-radius:999px; padding:2px 9px; vertical-align:4px; }
.ev-table { width:100%; border-collapse:collapse; margin-top:12px; font-size:14.5px; }
.ev-table th, .ev-table td { border-bottom:1px solid var(--line); padding:9px 6px; text-align:left; vertical-align:top; }
.ev-table th { font-size:12.5px; color:var(--muted); font-weight:800; }
.ev-table td.n { text-align:center; font-weight:800; }
.ev-table .y { color:#15803d; font-weight:900; } .ev-table .x { color:#6b7280; font-weight:800; }
.ev-table tr.no td { background:#fafaf8; }
.ev-table small { color:var(--muted); }
.ev-memo { white-space:pre-wrap; color:#3b4352; font-size:13.5px; }
.ev-form { display:grid; gap:8px; margin-top:10px; }
.ev-form label { font-weight:800; font-size:13px; color:var(--navy); }
@media (max-width: 640px) { .ev-stats b { font-size:22px; } .ev-table .ph { display:none; } }
`;

export async function renderEvents(ctx) {
  C = ctx;
  if (!document.getElementById("ev-css")) { const s = document.createElement("style"); s.id = "ev-css"; s.textContent = CSS; document.head.appendChild(s); }
  C.root.innerHTML = `<p class="muted">불러오는 중…</p>`;
  await loadEvents();
  await loadRsvps();
  draw();
}

async function loadEvents() {
  const { data } = await C.sb.from("events").select("*").order("day", { ascending: false });
  es.events = data || [];
  const today = kstToday();
  if (!es.events.find((e) => e.id === es.cur)) {
    const upcoming = es.events.filter((e) => e.day >= today).sort((a, b) => a.day.localeCompare(b.day));
    es.cur = (upcoming[0] || es.events[0])?.id || null;
  }
}
async function loadRsvps() {
  if (!es.cur) { es.rsvps = []; return; }
  const { data } = await C.sb.from("event_rsvps").select("*").eq("event_id", es.cur).order("updated_at", { ascending: false });
  es.rsvps = data || [];
}

// 강아지 정보를 받는 이벤트: 참석 강아지·견종·몸무게·보호자 번호, 그 아래 불참 강아지·보호자 번호
function dogList(yes, no) {
  const esc = C.esc, dogs = yes.flatMap(dogsOf), gone = no.flatMap(dogsOf);
  return `
      <div class="ev-stats" style="grid-template-columns:1fr 1fr">
        <div class="yes"><b>${dogs.length}</b><small>참석 강아지</small></div>
        <div class="no"><b>${gone.length}</b><small>불참 강아지</small></div>
      </div>
      ${dogs.length ? `<table class="ev-table">
        <thead><tr><th>강아지</th><th>견종</th><th>몸무게</th><th>보호자 번호</th></tr></thead>
        <tbody>${dogs.map((d) => `<tr><td><b>${esc(d.name)}</b></td><td>${esc(d.breed)}</td><td><b>${esc(d.kg)}</b></td><td style="white-space:nowrap">${esc(fmtPhone(d.phone))}</td></tr>`).join("")}</tbody></table>`
    : `<p class="muted" style="margin-top:14px">아직 참석하는 강아지가 없어요.</p>`}
      ${gone.length ? `<h3 style="margin:22px 0 0;font-size:16px;color:var(--navy)">불참 강아지</h3>
      <table class="ev-table">
        <thead><tr><th>강아지</th><th>보호자 번호</th></tr></thead>
        <tbody>${gone.map((d) => `<tr class="no"><td><b>${esc(d.name)}</b></td><td style="white-space:nowrap">${esc(fmtPhone(d.phone))}</td></tr>`).join("")}</tbody></table>` : ""}`;
}

function draw() {
  const esc = C.esc, root = C.root, today = kstToday();
  const ev = es.events.find((e) => e.id === es.cur);
  const yes = es.rsvps.filter((r) => r.attend), no = es.rsvps.filter((r) => !r.attend);
  const people = yes.reduce((a, r) => a + (r.people || 0), 0);
  // 참석을 누른(응답한) 시간 순서, 최근 것이 맨 위. 참석이 위, 불참은 그 아래
  const recent = (a, b) => (b.updated_at || "").localeCompare(a.updated_at || "");
  const rows = [...yes.sort(recent), ...no.sort(recent)];
  const closed = ev && (!ev.open || ev.day < today);

  root.innerHTML = `
    <div class="ev-pick">
      ${es.events.map((e) => `<button class="ev-chip ${e.id === es.cur ? "on" : ""}" data-ev="${e.id}">${esc(e.title)}<small>${+e.day.slice(5, 7)}/${+e.day.slice(8, 10)}</small></button>`).join("")}
      <button class="btn ghost sm" id="ev-new">＋ 새 이벤트</button>
    </div>
    ${!ev ? `<section class="card"><p class="muted">아직 이벤트가 없어요. ‘＋ 새 이벤트’를 눌러 만들어 주세요.</p></section>` : `
    <section class="card">
      <div class="ev-head">
        <div>
          <h2>${esc(ev.title)}${closed ? `<span class="ev-closed">응답 마감</span>` : ""}</h2>
          <span class="when">${dateLabel(ev.day)}</span>
          ${ev.note ? `<p class="note">${esc(ev.note)}</p>` : ""}
        </div>
        <div class="acts">
          <button class="btn primary sm" id="ev-copy">🔗 보호자 링크 복사</button>
          <button class="btn ghost sm" id="ev-reload">새로고침</button>
          <button class="btn ghost sm" id="ev-edit">수정</button>
          <button class="btn ghost sm" id="ev-toggle">${ev.open ? "응답 마감하기" : "응답 다시 받기"}</button>
        </div>
      </div>
      ${ev.ask_weight ? dogList(yes, no) : `<div class="ev-stats">
        <div class="yes"><b>${yes.length}</b><small>참석 (가족)</small></div>
        ${ev.ask_people ? `<div class="yes"><b>${people}</b><small>참석 인원</small></div>` : ""}
        <div class="no"><b>${no.length}</b><small>불참</small></div>
        <div><b>${es.rsvps.length}</b><small>응답 합계</small></div>
      </div>
      ${rows.length ? `<table class="ev-table">
        <thead><tr><th>강아지</th><th>참석</th>${ev.ask_people ? `<th style="text-align:center">인원</th>` : ""}<th class="ph">보호자 번호</th><th>남긴 말</th></tr></thead>
        <tbody>${rows.map((r) => `<tr class="${r.attend ? "" : "no"}">
          <td><b>${esc(r.dog_names)}</b><br><small>${when(r.updated_at)}</small></td>
          <td>${r.attend ? `<span class="y">참석</span>` : `<span class="x">불참</span>`}</td>
          ${ev.ask_people ? `<td class="n">${r.attend ? `${r.people}명` : "-"}</td>` : ""}
          <td class="ph"><small>${esc(fmtPhone(r.phone))}</small></td>
          <td class="ev-memo">${esc(r.memo || "")}</td></tr>`).join("")}</tbody></table>`
        : `<p class="muted" style="margin-top:14px">아직 응답이 없어요. 위의 ‘보호자 링크 복사’를 눌러 단톡방이나 카톡으로 보내 주세요.</p>`}`}
    </section>`}`;

  $$("[data-ev]", root).forEach((b) => b.addEventListener("click", async () => { es.cur = b.dataset.ev; await loadRsvps(); draw(); }));
  $("#ev-new", root)?.addEventListener("click", () => openForm(null));
  $("#ev-edit", root)?.addEventListener("click", () => openForm(ev));
  $("#ev-reload", root)?.addEventListener("click", async () => { await loadEvents(); await loadRsvps(); draw(); C.toast("새로 불러왔어요"); });
  $("#ev-copy", root)?.addEventListener("click", async () => {
    const text = `[댕겨올개] ${ev.title} 참석 여부 알려 주세요 🐶\n${dateLabel(ev.day)}\n아래 링크에서 ${ev.ask_people ? "참석/불참과 오시는 인원을 골라 주세요." : "참석/불참을 골라 주세요."}${ev.ask_weight ? " 강아지 견종과 몸무게도 적어 주세요." : ""}\n${linkOf(ev.token)}`;
    try { await navigator.clipboard.writeText(text); C.toast("안내 글과 링크를 복사했어요. 카톡에 붙여 넣으세요."); }
    catch { window.uiPrompt ? window.uiPrompt("아래 글을 복사해 주세요", text) : prompt("아래 글을 복사해 주세요", text); }
  });
  $("#ev-toggle", root)?.addEventListener("click", async () => {
    const { error } = await C.sb.from("events").update({ open: !ev.open }).eq("id", ev.id);
    if (error) return C.toast("바꾸지 못했어요: " + error.message);
    await loadEvents(); draw(); C.toast(ev.open ? "응답을 마감했어요" : "응답을 다시 받아요");
  });
}

function openForm(ev) {
  const esc = C.esc;
  const ov = document.createElement("div");
  ov.className = "modal-back";
  ov.style.cssText = "position:fixed;inset:0;z-index:1000;background:rgba(0,20,50,.5);display:flex;align-items:center;justify-content:center;padding:16px";
  ov.innerHTML = `<div class="card" style="width:min(460px,100%);margin:0">
    <h2 style="margin:0;color:var(--navy)">${ev ? "이벤트 수정" : "새 이벤트"}</h2>
    <div class="ev-form">
      <label>이벤트 이름</label><input id="evf-title" value="${esc(ev?.title || "")}" placeholder="예: 크리스마스 파티">
      <label>날짜</label><input id="evf-day" type="date" value="${esc(ev?.day || "")}">
      <label>보호자에게 보일 안내 <small class="muted">선택</small></label>
      <textarea id="evf-note" rows="3" placeholder="예: 오후 2시 · 댕겨올개 2층 · 간식 준비해 드려요">${esc(ev?.note || "")}</textarea>
      <label><input type="checkbox" id="evf-people" ${ev?.ask_people === false ? "" : "checked"} style="width:auto"> 오시는 인원 받기</label>
      <label><input type="checkbox" id="evf-weight" ${ev?.ask_weight ? "checked" : ""} style="width:auto"> 강아지 견종·몸무게 받기</label>
    </div>
    <div class="row" style="margin-top:14px">
      ${ev ? `<button class="btn danger sm" id="evf-del">삭제</button>` : ""}
      <span class="grow" style="flex:1"></span>
      <button class="btn ghost sm" id="evf-cancel">취소</button>
      <button class="btn primary sm" id="evf-save">저장</button>
    </div></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
  $("#evf-cancel", ov).addEventListener("click", close);
  $("#evf-save", ov).addEventListener("click", async () => {
    const title = $("#evf-title", ov).value.trim(), day = $("#evf-day", ov).value, note = $("#evf-note", ov).value.trim() || null;
    if (!title || !day) return C.toast("이벤트 이름과 날짜를 넣어 주세요");
    const ask_people = $("#evf-people", ov).checked, ask_weight = $("#evf-weight", ov).checked;
    const q = ev ? C.sb.from("events").update({ title, day, note, ask_people, ask_weight }).eq("id", ev.id).select().single()
      : C.sb.from("events").insert({ title, day, note, ask_people, ask_weight }).select().single();
    const { data, error } = await q;
    if (error) return C.toast("저장하지 못했어요: " + error.message);
    es.cur = data.id; close(); await loadEvents(); await loadRsvps(); draw(); C.toast("저장했어요");
  });
  $("#evf-del", ov)?.addEventListener("click", async () => {
    const ok = window.uiConfirm ? await window.uiConfirm(`‘${ev.title}’ 이벤트와 받은 응답 ${es.rsvps.length}개를 모두 지울까요? 되돌릴 수 없어요.`) : confirm("지울까요?");
    if (!ok) return;
    const { error } = await C.sb.from("events").delete().eq("id", ev.id);
    if (error) return C.toast("지우지 못했어요: " + error.message);
    es.cur = null; close(); await loadEvents(); await loadRsvps(); draw(); C.toast("지웠어요");
  });
}
