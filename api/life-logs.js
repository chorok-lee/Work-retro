/* Life 루틴 체크 기록은 habit-track의 로그 DB에서 직접 읽고 씁니다. */
import { CFG, notion, queryAll, dbProps, byName, byType, readText, requireToken, fail } from "./_notion.js";
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
export default async function handler(req, res) {
  if (!requireToken(res)) return;
  try {
    const props = await dbProps(CFG.habitLogsDb), used = new Set();
    const pHabit = byName(props, ["습관", "Habit", "항목"], ["relation"], used) || byType(props, ["relation"], used);
    const pDate = byName(props, ["날짜", "Date"], ["date"], used) || byType(props, ["date"], used);
    if (!pHabit || !pDate) throw Object.assign(new Error("Habit Logs DB에 습관 relation과 날짜 속성이 필요합니다."), { status: 500 });
    if (req.method === "GET") {
      const { from, to } = req.query || {};
      if (!isDate(from) || !isDate(to)) return res.status(400).json({ error: "from·to(YYYY-MM-DD)가 필요합니다." });
      const rows = await queryAll(CFG.habitLogsDb, { filter: { and: [
        { property: pDate, date: { on_or_after: from } }, { property: pDate, date: { on_or_before: to } },
      ] } });
      const logs = rows.map(p => ({ id: p.id, itemId: p.properties?.[pHabit]?.relation?.[0]?.id || "", date: p.properties?.[pDate]?.date?.start || "" })).filter(x => x.itemId && x.date);
      return res.status(200).json({ logs });
    }
    const b = req.body || {};
    if (req.method === "POST") {
      if (!b.itemId || !isDate(b.date)) return res.status(400).json({ error: "itemId와 date가 필요합니다." });
      const found = await queryAll(CFG.habitLogsDb, { filter: { and: [
        { property: pHabit, relation: { contains: b.itemId } }, { property: pDate, date: { equals: b.date } },
      ] } });
      if (found.length) return res.status(200).json({ id: found[0].id });
      const page = await notion("/pages", { method: "POST", body: { parent: { database_id: CFG.habitLogsDb }, properties: {
        [pHabit]: { relation: [{ id: b.itemId }] }, [pDate]: { date: { start: b.date } },
      } } });
      return res.status(200).json({ id: page.id });
    }
    if (req.method === "DELETE") {
      if (!b.id) return res.status(400).json({ error: "id가 필요합니다." });
      await notion(`/pages/${b.id}`, { method: "PATCH", body: { archived: true } });
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: "GET, POST, DELETE만 지원합니다." });
  } catch (e) { fail(res, e); }
}
