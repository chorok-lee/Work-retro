/* /api/tasks — 오늘 할 일 (노션 과업 DB에서 마감일이 그날인 과업)
   GET    ?date=YYYY-MM-DD        →  { tasks: [{ id, title, date, done, priority, priorityColor, url }], tasksDb }
   GET    ?from=YYYY-MM-DD&to=YYYY-MM-DD  →  같은 모양, 마감일이 그 사이인 과업 (회고의 할 일 대시보드)
   POST   { title, date, priority?, weekly? } →  { task }   (마감일 = date 로 새 과업, 우선순위는 노션 선택지 중 하나)
   weekly: '주간' 체크박스 — 이번 주 반드시 끝낼 일(큰 개구리, 마감일 = 그 주 금요일).
           하루 조회(?date)에서는 빼고, 기간 조회(?from·to)에서는 weekly: true로 함께 돌려줌
   GET 응답의 priorities: [{ name, color }] — 노션 우선순위 선택지(폐기 제외), 추가할 때 고르는 목록
   PATCH  { id, done?, title?, priority?, date?, pinned?, order? } →  { ok }  (완료·이름·우선순위·마감일·고정·순서 수정, priority ""는 비움)
   DELETE { id }                  →  { ok }     (노션 페이지 보관 처리)

   앱과 노션 어느 쪽에서 바꿔도 같은 DB 행을 고치므로, 다시 불러오면 맞춰집니다.
   우선순위가 '폐기'인 과업은 보여주지 않습니다. */

import { CFG, notion, queryAll, dbProps, byName, byType, readText, requireToken, fail } from "./_notion.js";

const taskDb = CFG.tasksDb;
async function taskProps() {
  const props = await dbProps(taskDb);
  const used = new Set();
  const pTitle    = byName(props, ["이름", "Name", "제목"], ["title"], used) || byType(props, ["title"], used);
  const pDue      = byName(props, ["마감일", "마감", "Due", "날짜", "Date"], ["date"], used) || byType(props, ["date"], used);
  const pDone     = byName(props, ["완료", "Done"], ["checkbox"], used) || byType(props, ["checkbox"], used);
  const pPriority = byName(props, ["우선순위", "Priority"], ["select", "status"], used);
  const pWeekly   = byName(props, ["주간", "Weekly"], ["checkbox"], used);   // 없으면 주간 기능 없이 동작
  const pPinned   = byName(props, ["고정", "Pin", "Pinned"], ["checkbox"], used);   // 할 일 맨 위 고정
  const pOrder    = byName(props, ["순서", "Order"], ["number"], used);             // 이번 주 목표 순서
  if (!pTitle || !pDue || !pDone) {
    const e = new Error("할 일 DB에서 이름(title)·마감일(date)·완료(checkbox) 속성을 찾지 못했습니다.");
    e.status = 500;
    e.hint = `현재 DB의 속성: ${Object.keys(props).join(", ")}`;
    throw e;
  }
  const pType = pPriority ? props[pPriority].type : "";
  const options = (pPriority ? props[pPriority][pType]?.options || [] : [])
    .filter((o) => o.name !== "폐기")
    .map((o) => ({ name: o.name, color: o.color || "default" }))
    .sort((a, z) => (RANK[a.name] ?? 4) - (RANK[z.name] ?? 4));
  return { pTitle, pDue, pDone, pPriority, pWeekly, pPinned, pOrder, pType, options };
}

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const plain = (rich) => (rich || []).map((t) => t.plain_text).join("").trim();
const RANK = { 핵심: 0, 높음: 1, 보통: 2, Backlog: 3, 낮음: 3 };

const toTask = (P) => (page) => ({
  id: page.id,
  title: plain(page.properties?.[P.pTitle]?.title) || "(제목 없음)",
  date: String(page.properties?.[P.pDue]?.date?.start || "").slice(0, 10),
  done: !!page.properties?.[P.pDone]?.checkbox,
  priority: P.pPriority ? readText(page.properties?.[P.pPriority]) : "",
  /* 노션 선택지 색 그대로 (default·gray·brown·orange·yellow·green·blue·purple·pink·red) */
  priorityColor: P.pPriority ? (() => { const v = page.properties?.[P.pPriority]; return v?.select?.color || v?.status?.color || "default"; })() : "",
  url: page.url || "",
  weekly: P.pWeekly ? !!page.properties?.[P.pWeekly]?.checkbox : false,
  pinned: P.pPinned ? !!page.properties?.[P.pPinned]?.checkbox : false,
  order: P.pOrder ? page.properties?.[P.pOrder]?.number ?? null : null,
});

export default async function handler(req, res) {
  if (!requireToken(res)) return;

  try {
    const P = await taskProps();
    const b = req.body && typeof req.body === "object" ? req.body : {};
    const lifeMode = req.headers?.["x-frogbox-mode"] === "life";
    const props = await dbProps(taskDb);
    const pMode = byName(props, ["Work / Life", "Work/Life", "영역", "구분", "Mode"], ["select", "status"]);
    if (!pMode) throw Object.assign(new Error("과업 목록 DB에서 Work / Life 구분 속성을 찾지 못했습니다."), { status: 500 });

    if (req.method === "GET") {
      const { date, from, to } = req.query || {};
      const range = isDate(from) && isDate(to);
      if (!isDate(date) && !range) return res.status(400).json({ error: "date 또는 from·to(YYYY-MM-DD)가 필요합니다." });
      const filter = range
        ? { and: [{ property: P.pDue, date: { on_or_after: from } }, { property: P.pDue, date: { on_or_before: to } }] }
        : { property: P.pDue, date: { equals: date } };
      const modeFilter = { property: pMode, [props[pMode].type]: { equals: lifeMode ? "Life" : "Work" } };
      const rows = await queryAll(taskDb, { filter: { and: [filter, modeFilter] } });
      const tasks = rows
        .map(toTask(P))
        .filter((t) => t.priority !== "폐기" && (range || !t.weekly))
        .sort((a, z) => (a.done - z.done) || ((RANK[a.priority] ?? 4) - (RANK[z.priority] ?? 4)));
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ tasks, tasksDb: taskDb, priorities: P.options, weeklyReady: !!P.pWeekly });
    }

    if (req.method === "POST") {
      const title = String(b.title || "").trim().slice(0, 200);
      if (!title || !isDate(b.date)) return res.status(400).json({ error: "title과 date(YYYY-MM-DD)가 필요합니다." });
      const page = await notion("/pages", {
        method: "POST",
        body: {
          parent: { database_id: taskDb },
          properties: {
            [P.pTitle]: { title: [{ text: { content: title } }] },
            [P.pDue]: { date: { start: b.date } },
            [P.pDone]: { checkbox: false },
            [pMode]: { [props[pMode].type]: { name: lifeMode ? "Life" : "Work" } },
            ...(b.weekly && P.pWeekly ? { [P.pWeekly]: { checkbox: true } } : {}),
            ...(P.pPriority && P.options.some((o) => o.name === b.priority)
              ? { [P.pPriority]: { [P.pType]: { name: b.priority } } } : {}),
          },
        },
      });
      return res.status(200).json({ task: toTask(P)(page) });
    }

    if (req.method === "PATCH") {
      if (!b.id) return res.status(400).json({ error: "id가 필요합니다." });
      const properties = {};
      if (typeof b.done === "boolean") properties[P.pDone] = { checkbox: b.done };
      if (typeof b.title === "string" && b.title.trim()) properties[P.pTitle] = { title: [{ text: { content: b.title.trim().slice(0, 200) } }] };
      if (typeof b.priority === "string" && P.pPriority) {
        if (b.priority === "") properties[P.pPriority] = { [P.pType]: null };
        else if (P.options.some((o) => o.name === b.priority)) properties[P.pPriority] = { [P.pType]: { name: b.priority } };
      }
      if (isDate(b.date)) properties[P.pDue] = { date: { start: b.date } };
      if (typeof b.pinned === "boolean" && P.pPinned) properties[P.pPinned] = { checkbox: b.pinned };
      if (typeof b.order === "number" && P.pOrder) properties[P.pOrder] = { number: b.order };
      if (!Object.keys(properties).length) return res.status(400).json({ error: "바꿀 값(done, title, priority, date, pinned, order)이 없습니다." });
      await notion(`/pages/${b.id}`, { method: "PATCH", body: { properties } });
      return res.status(200).json({ ok: true });
    }

    if (req.method === "DELETE") {
      if (!b.id) return res.status(400).json({ error: "id가 필요합니다." });
      await notion(`/pages/${b.id}`, { method: "PATCH", body: { archived: true } });
      return res.status(200).json({ ok: true });
    }

    res.status(405).json({ error: "GET, POST, PATCH, DELETE만 지원합니다." });
  } catch (e) {
    fail(res, e);
  }
}
