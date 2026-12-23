/* Life 루틴: habit-track과 같은 Notion 습관/기록 DB를 사용하고 소유자는 초록으로 고정합니다. */
import { CFG, queryAll, dbProps, byName, byType, readText, requireToken, fail } from "./_notion.js";

const plain = (v) => (v || []).map((x) => x.plain_text).join("").trim();
const parseFreq = (s) => {
  s = String(s || "");
  if (/매일|daily/i.test(s)) return { kind: "daily", target: 7 };
  const m = s.match(/(\d+)\s*회/) || s.match(/^\s*(\d+)\s*$/);
  return m ? { kind: "weekly", target: Math.max(1, Math.min(7, +m[1])) } : { kind: "daily", target: 7 };
};
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "GET만 지원합니다." });
  if (!requireToken(res)) return;
  try {
    const props = await dbProps(CFG.habitItemsDb), used = new Set();
    const title = byName(props, ["이름", "Name", "제목"], ["title"], used) || byType(props, ["title"], used);
    const active = byName(props, ["활성", "Active", "사용"], ["checkbox"], used) || byType(props, ["checkbox"], used);
    const freq = byName(props, ["목표 빈도", "목표빈도", "빈도", "Frequency"], ["select"], used) || byType(props, ["select"], used);
    const owner = byName(props, ["소유자", "담당자", "주인", "사람", "멤버", "이름표", "Owner", "Person", "Member", "Who"], ["select", "status", "multi_select", "people", "rich_text", "formula"], used) || byType(props, ["select", "status", "multi_select", "people", "rich_text", "formula"], used);
    const rows = await queryAll(CFG.habitItemsDb, active ? { filter: { property: active, checkbox: { equals: true } } } : {});
    const items = rows.map(p => ({ page: p, name: plain(p.properties?.[title]?.title), owner: owner ? readText(p.properties?.[owner]) : "", ...parseFreq(freq ? p.properties?.[freq]?.select?.name : "") }))
      .filter(x => x.owner === "초록")
      .map(x => ({ id: x.page.id, name: x.name || "(이름 없음)", kind: x.kind, target: x.target, start: x.page.created_time || "" }));
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ items, itemsDb: CFG.habitItemsDb, logsDb: CFG.habitLogsDb, owner: "초록" });
  } catch (e) { fail(res, e); }
}
