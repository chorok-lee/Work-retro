import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { extractTags, suggestTriesByRules, splitLines, reportByRules, splitBold, stripBold, groupTasksByRules, OTHER_WORK, WEEKLY_ITEMS } from "../api/_keywords.js";

/* ────────────────────────────────────────────────────────────
   FrogBox — 개구리(핵심 과업)를 먼저 먹는 개인 업무 회고
   할 일(업무 루틴)마다 주간 목표 횟수를 두고, 날짜별로 체크합니다.
   [오늘] 탭: 오늘 할 일(노션 과업 DB, 마감일 = 그날) · 매일 루틴 체크 · 하루 평가
   [회고] 탭: 루틴·할 일·하루 평점 이번 주 요약 (누르면 자세히)
   [레슨런] 탭: 상황/문제 + 해볼 것 모아 보기, 오른쪽 위 +로 쓰기
──────────────────────────────────────────────────────────── */

/* 노션 연결 전(로컬 모드)에 쓰는 기본 항목 */
const DEFAULT_ITEMS = [
  { id:"log",   name:"업무 일지 작성",      kind:"weekday" },
  { id:"plan",  name:"하루 우선순위 정리",  kind:"weekday" },
  { id:"read",  name:"책 30분 읽기",        kind:"daily" },
  { id:"rest",  name:"한 주 돌아보기",      kind:"weekend" },
];

/* 한 주 = 월~일 7일. 루틴 목표일은 평일(월~금) · 주말(토·일) · 매일 셋 중 하나 (예전 '주 N회'는 평일로 봄) */
const WEEK=7;
const schedOf = (h) => h.kind==="daily"||h.kind==="weekend" ? h.kind : "weekday";
const tgtOf = (h) => h.target || ({daily:7,weekday:5,weekend:2})[schedOf(h)];
const freqLabel = (h) => h.target ? `${h.target}회/주` : ({daily:"매일",weekday:"평일",weekend:"주말"})[schedOf(h)];
/* 매일 → 평일 → 주말 순으로, 같은 주기면 가나다순 */
const sortItems = (list) => [...(list||[])].sort((a,b)=>{
  const ta=tgtOf(a), tb=tgtOf(b);
  if(ta!==tb) return tb-ta;
  return String(a.name||"").localeCompare(String(b.name||""),"ko");
});

const toISO=(d)=>{const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,"0"),day=String(d.getDate()).padStart(2,"0");return `${y}-${m}-${day}`;};
const fromISO=(s)=>{const [y,m,d]=s.split("-").map(Number);return new Date(y,m-1,d);};
const addDays=(d,n)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x;};
const mondayOf=(d)=>{const x=new Date(d);x.setDate(x.getDate()-((x.getDay()+6)%7));return x;};
/* 한 주(월~일) 날짜 */
const weekDatesFrom=(mon)=>Array.from({length:WEEK},(_,i)=>toISO(addDays(mon,i)));
const DAYS=["월","화","수","목","금","토","일"];
const WD7=["월","화","수","목","금","토","일"];   // 날짜 표시용
const wdOf=(iso)=>WD7[(fromISO(iso).getDay()+6)%7];
const isWorkday=(iso)=>{const g=fromISO(iso).getDay();return g!==0&&g!==6;};
/* 그 날짜가 이 루틴의 목표일인지 */
const dueOn=(h,iso)=>{const s=schedOf(h);return s==="daily"||(s==="weekday")===isWorkday(iso);};
const prevDay=(iso)=>toISO(addDays(fromISO(iso),-1));
const nextDay=(iso)=>toISO(addDays(fromISO(iso),1));
/* "10월 3주차" — 주가 두 달에 걸치면 목요일이 속한 달로 셉니다 */
const weekOfMonth=(monISO)=>{const th=addDays(fromISO(monISO),3);return {m:th.getMonth()+1,w:Math.ceil(th.getDate()/7)};};
/* 노션 시각(UTC) 또는 날짜 → 이 기기 기준 YYYY-MM-DD */
const localISO=(s)=>{if(!s)return "";if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;const d=new Date(s);return isNaN(d)?"":toISO(d);};

/* ── 저장 계층 ───────────────────────────────────────────────
   1순위: 노션 (앱 내부 /api 경유 — 토큰은 서버에만 존재)
   2순위: 브라우저 localStorage (노션 미설정·오류 시 자동 전환)
─────────────────────────────────────────────────────────── */
const LS={
  get(k){try{return localStorage.getItem(k);}catch(e){return null;}},
  set(k,v){try{localStorage.setItem(k,v);}catch(e){}},
};

async function api(path,opts={}){
  const r=await fetch(path,{...opts,headers:{"Content-Type":"application/json",...(opts.headers||{})}});
  let data=null; try{data=await r.json();}catch(e){}
  if(!r.ok) throw new Error(data?.hint||data?.error||`요청 실패 (${r.status})`);
  if(data===null) throw new Error("API 서버에 연결하지 못해 이 기기에만 저장되고 있어요. (로컬에서는 vercel dev로 실행)");
  return data;
}

/* 마지막으로 노션에서 받은 데이터를 기기에 저장해 두었다가 다음에 바로 띄웁니다 */
const CACHE_KEY="wr_cache_v1";
const readCache=()=>{
  try{const c=JSON.parse(LS.get(CACHE_KEY)||"null");return c&&Array.isArray(c.res?.items)&&c.res.items.length&&c.logs?c:null;}
  catch(e){return null;}
};
/* 처음엔 최근 8주만 받아 화면을 띄우고, 1년 치 나머지는 뒤에서 이어 받습니다 */
const RECENT_WEEKS=8;
/* fresh가 덮는 날짜 구간은 fresh로 교체, 나머지는 기존 값 유지 */
const mergeLogs=(prev,fresh,{from,to})=>{
  const out={};
  for(const k of Object.keys(prev))if((from&&k<from)||(to&&k>to))out[k]=prev[k];
  return {...out,...fresh};
};

/* 노션 기록 배열 → { "YYYY-MM-DD": [항목id, ...] } */
function logsToMap(rows){
  const out={};
  for(const row of rows||[]){
    if(!row?.date||!row?.itemId) continue;
    if(!out[row.date]) out[row.date]=[];
    out[row.date].push(row.itemId);
  }
  return out;
}

export default function App(){
  const [lifeMode,setLifeMode]=useState(()=>localStorage.getItem("wr_mode")==="life");
  const [lifeItems,setLifeItems]=useState([]);
  const [lifeLogs,setLifeLogs]=useState({});
  const [lifeItemsDb,setLifeItemsDb]=useState("");
  const [cache0]=useState(readCache);
  const [items,setItems]=useState(()=>cache0?cache0.res.items:[]);
  const [logs,setLogs]=useState(()=>cache0?cache0.logs:{});
  /* 예전 주소 #review/lessons(회고 안의 레슨런 화면)로 들어오면 레슨런 탭으로 */
  const [tab,setTab]=useState(()=>/^#review\/lessons$/.test(window.location.hash||"")?"lessons":"todo");
  const [selDate,setSelDate]=useState(()=>toISO(new Date()));
  const [loaded,setLoaded]=useState(!!cache0);

  /* 노션 연결 상태: loading | notion | local */
  const [sync,setSync]=useState({mode:cache0?"notion":"loading",error:""});
  const [toast,setToast]=useState("");
  const [itemsDb,setItemsDb]=useState(()=>cache0?.res.itemsDb||"");
  const [ownerWarn,setOwnerWarn]=useState("");
  const [staleWarn,setStaleWarn]=useState("");
  const resRef=useRef(cache0?.res||null);
  const olderDone=useRef(false);
  const pending=useRef(new Map());   // 노션에 저장 중인 체크 — 새로 받은 데이터에 덮이지 않도록

  /* 레슨런: 노션 레슨런 DB, 연결 안 되면 이 기기에 저장 */
  const [lessons,setLessons]=useState(()=>Array.isArray(cache0?.lessons)?cache0.lessons:[]);
  const [lessonMode,setLessonMode]=useState(cache0?.lessons?"notion":"loading");   // loading | notion | local
  const [lessonNote,setLessonNote]=useState("");
  const lessonModeRef=useRef(lessonMode); lessonModeRef.current=lessonMode;

  /* 하루 평점 { "YYYY-MM-DD": 1~5 } — 노션 하루 평점 DB, 연결 안 되면 이 기기에 저장 */
  const [ratings,setRatings]=useState(()=>cache0?.ratings&&typeof cache0.ratings==="object"?cache0.ratings:{});
  const [ratingMode,setRatingMode]=useState(cache0?.ratings?"notion":"loading");
  const ratingModeRef=useRef(ratingMode); ratingModeRef.current=ratingMode;
  /* 오늘 할 일 { "YYYY-MM-DD": [task] } — 노션 과업 DB에서 마감일이 그날인 것.
     앱에서 바꾸면 바로 노션에 저장, 노션에서 바꾼 건 앱 복귀 시·1분마다 다시 불러와 반영 */
  const [tasks,setTasks]=useState({});
  const [tasksErr,setTasksErr]=useState("");
  const [tasksDb,setTasksDb]=useState("");
  const [priorities,setPriorities]=useState([]);   // 노션 우선순위 선택지 [{ name, color }]
  /* 회고의 할 일 대시보드 — 최근 4주(이번 주 금요일까지) 마감 과업 */
  const [rangeTasks,setRangeTasks]=useState(null);   // null = 불러오는 중
  const taskWriteAt=useRef(0);   // 쓰기 이후에 시작되지 않은 조회 결과는 버림(방금 바꾼 값이 되돌아가지 않도록)
  const syncModeRef=useRef("loading");
  const selDateRef=useRef(null);

  /* 저녁 6시~자정에는 평점 모듈을 펼쳐 둡니다 — 시각이 바뀌는 걸 1분마다 확인 */
  const [hour,setHour]=useState(()=>new Date().getHours());
  useEffect(()=>{const t=setInterval(()=>setHour(new Date().getHours()),60000);return()=>clearInterval(t);},[]);

  /* 화면 이동 — 회고 하위 화면 #review/<이름>, 루틴 상세 #item/<id>. 폰의 뒤로가기로 닫힘 */
  const parseHash=()=>{const h=window.location.hash||"";const a=h.match(/^#item\/(.+)$/),b=h.match(/^#review\/(\w+)$/);
    return {item:a?decodeURIComponent(a[1]):null,sub:b&&b[1]!=="lessons"?b[1]:null};};
  const [detailId,setDetailId]=useState(()=>parseHash().item);
  const [subView,setSubView]=useState(()=>parseHash().sub);
  const pushed=useRef(0);   // 이 앱이 쌓은 기록 수 — 그만큼은 history.back()으로 닫음
  useEffect(()=>{
    const on=()=>{const {item,sub}=parseHash();pushed.current=Math.max(0,pushed.current-1);
      setDetailId(item);setSubView(prev=>sub??(item?prev:null));};
    window.addEventListener("popstate",on);return()=>window.removeEventListener("popstate",on);
  },[]);
  const base=()=>window.location.pathname+window.location.search;
  useEffect(()=>{if(/^#review\/lessons$/.test(window.location.hash||""))window.history.replaceState(null,"",base());},[]);
  const openSub=(name)=>{window.history.pushState({s:1},"",`#review/${name}`);pushed.current++;setSubView(name);};
  const openDetail=(id)=>{window.history.pushState({d:1},"",`#item/${encodeURIComponent(id)}`);pushed.current++;setDetailId(id);};
  const goBack=()=>{
    if(pushed.current>0){window.history.back();return;}
    if(detailId){setDetailId(null);window.history.replaceState(null,"",subView?`#review/${subView}`:base());}
    else{setSubView(null);window.history.replaceState(null,"",base());}
  };

  /* 저장 중이거나, 조회를 시작한 뒤에 한 체크를 새로 받은 기록 위에 다시 얹기 */
  const withPending=(map,started)=>{
    for(const [key,v] of pending.current)if(!v.inflight&&v.at<started)pending.current.delete(key);
    if(!pending.current.size)return map;
    const out={...map};
    for(const [key,{on}] of pending.current){
      const [id,d]=key.split("|");const day=out[d]||[];
      const next=on?(day.includes(id)?day:[...day,id]):day.filter(x=>x!==id);
      if(next.length)out[d]=next;else delete out[d];
    }
    return out;
  };

  const loadFromNotion=async()=>{
    const now=new Date(),to=toISO(now),started=Date.now();
    const from=toISO(addDays(mondayOf(now),-(RECENT_WEEKS-1)*7));
    const [res,ls]=await Promise.all([api("/api/items"),api(`/api/logs?from=${from}&to=${to}`)]);
    if(!Array.isArray(res?.items)||!res.items.length)
      throw new Error("노션에서 가져온 루틴이 없어요. '활성' 체크가 켜진 루틴이 있는지 확인해주세요.");
    resRef.current=res;
    setItems(res.items);
    /* 직전이 로컬 모드였다면 그 기록은 섞지 않음 */
    setLogs(prev=>withPending(mergeLogs(sync.mode==="local"?{}:prev,logsToMap(ls?.logs),{from,to}),started));
    if(res.itemsDb) setItemsDb(res.itemsDb);
    setOwnerWarn(res.ownerWarn||"");
    return {from};
  };
  const loadLife=async()=>{
    const now=new Date(),to=toISO(now),from=toISO(addDays(mondayOf(now),-53*7));
    const [r,l]=await Promise.all([api("/api/life-items"),api(`/api/life-logs?from=${from}&to=${to}`)]);
    setLifeItems(r.items||[]); setLifeItemsDb(r.itemsDb||"");
    setLifeLogs(logsToMap(l.logs));
    if(r.itemsDb) setItemsDb(r.itemsDb);
  };
  const loadModeTasks=async(date, mode=syncModeRef.current)=>{
    if(!date||mode!=="notion")return;
    try{
      const r=await api(`/api/tasks?date=${date}`,{headers:{"x-frogbox-mode":lifeMode?"life":"work"}});
      setTasks(p=>({...p,[date]:r.tasks||[]})); setTasksDb(r.tasksDb||""); setPriorities(r.priorities||[]); setTasksErr("");
    }catch(e){setTasksErr(e.message||"할 일을 불러오지 못했어요.");}
  };
  const taskRequest=(opts={})=>({ ...opts, headers:{...(opts.headers||{}),"x-frogbox-mode":lifeMode?"life":"work"} });

  /* 8주보다 오래된 기록(최근 1년)은 화면을 띄운 뒤 받아 합칩니다 */
  const loadOlder=async(recentFrom)=>{
    if(olderDone.current)return;
    const from=toISO(addDays(mondayOf(new Date()),-53*7));
    const to=toISO(addDays(fromISO(recentFrom),-1)),started=Date.now();
    try{
      const ls=await api(`/api/logs?from=${from}&to=${to}`);
      setLogs(prev=>withPending(mergeLogs(prev,logsToMap(ls?.logs),{from,to}),started));
      olderDone.current=true;
    }catch(e){ /* 다음에 앱으로 돌아올 때 다시 시도 */ }
  };

  const loadFromLocal=()=>{
    const h=LS.get("wr_items"),l=LS.get("wr_logs");
    if(h){try{setItems(JSON.parse(h));}catch{setItems(DEFAULT_ITEMS);}}
    else setItems(DEFAULT_ITEMS);
    if(l)try{setLogs(JSON.parse(l));}catch{}
  };

  const loadLessonsLocal=(why)=>{
    try{const l=JSON.parse(LS.get("wr_lessons")||"[]");setLessons(Array.isArray(l)?l:[]);}catch{setLessons([]);}
    setLessonMode("local"); setLessonNote(why||"");
  };
  const loadLessons=async()=>{
    const from=toISO(addDays(mondayOf(new Date()),-53*7));
    try{
      const r=await api(`/api/lessons?from=${from}`);
      setLessons(Array.isArray(r?.lessons)?r.lessons:[]);
      setLessonMode("notion"); setLessonNote("");
    }catch(e){
      /* 이미 노션 레슨런을 보여주는 중이면 그대로 둠 */
      if(lessonModeRef.current!=="notion") loadLessonsLocal(`레슨런 DB에 연결하지 못해 이 기기에만 저장돼요. ${e.message||""}`);
    }
  };

  const loadRatingsLocal=()=>{
    try{const r=JSON.parse(LS.get("wr_ratings")||"{}");setRatings(r&&typeof r==="object"?r:{});}catch{setRatings({});}
    setRatingMode("local");
  };
  const loadRatings=async()=>{
    const from=toISO(addDays(mondayOf(new Date()),-53*7));
    try{
      const r=await api(`/api/ratings?from=${from}`);
      const map={}; for(const x of r?.ratings||[]) if(x.date&&x.score) map[x.date]=x.score;
      setRatings(map); setRatingMode("notion");
    }catch(e){
      if(ratingModeRef.current!=="notion") loadRatingsLocal();
    }
  };

  const loadTasks=async(date,mode=syncModeRef.current)=>{
    if(!date) return;
    if(mode==="local"){
      try{const all=JSON.parse(LS.get("wr_tasks")||"{}");setTasks(all&&typeof all==="object"?all:{});}catch{setTasks({});}
      return;
    }
    if(mode!=="notion") return;
    const started=Date.now();
    try{
      const r=await api(`/api/tasks?date=${date}`);
      if(taskWriteAt.current>=started) return;
      setTasks(p=>({...p,[date]:Array.isArray(r?.tasks)?r.tasks:[]}));
      setTasksErr("");
      if(r?.tasksDb) setTasksDb(r.tasksDb);
      if(Array.isArray(r?.priorities)) setPriorities(r.priorities);
    }catch(e){ setTasksErr(e.message||"할 일을 불러오지 못했어요."); }
  };

  /* 이번 주 큰 개구리 — 노션 과업 DB에서 '주간'이 켜진 과업(마감일 = 그 주 금요일). 고른 날짜의 지난주~이번 주를 불러옴 */
  const [bigTasks,setBigTasks]=useState(null);   // null = 불러오는 중
  const bigWriteAt=useRef(0);
  const loadBig=async(date=selDateRef.current,mode=syncModeRef.current)=>{
    if(!date) return;
    if(mode==="local"){try{const a=JSON.parse(LS.get("wr_big")||"[]");setBigTasks(Array.isArray(a)?a:[]);}catch{setBigTasks([]);}return;}
    if(mode!=="notion") return;
    const mon=mondayOf(fromISO(date)), started=Date.now();
    try{
      const r=await api(`/api/tasks?from=${toISO(addDays(mon,-7))}&to=${toISO(addDays(mon,6))}`);
      if(bigWriteAt.current>=started) return;
      setBigTasks((r?.tasks||[]).filter(t=>t.weekly));
    }catch(e){ setBigTasks(p=>p||[]); }
  };

  const loadRangeTasks=async(mode=syncModeRef.current)=>{
    if(mode!=="notion") return;
    const mon=mondayOf(new Date()), from=toISO(addDays(mon,-21)), to=toISO(addDays(mon,6));
    try{
      const r=await api(`/api/tasks?from=${from}&to=${to}`);
      setRangeTasks(Array.isArray(r?.tasks)?r.tasks:[]);
    }catch(e){ setRangeTasks(p=>p||[]); }
  };

  const lastLoad=useRef(0);
  const refresh=async()=>{
    try{
      const info=await loadFromNotion();
      setSync({mode:"notion",error:""});
      setStaleWarn("");
      loadOlder(info.from);
      loadLessons();
      loadRatings();
      loadTasks(selDateRef.current,"notion");
      loadRangeTasks("notion");
      loadBig(selDateRef.current,"notion");
    }
    catch(e){
      if(sync.mode==="notion") setStaleWarn("노션에 연결하지 못해 마지막으로 불러온 기록을 보여주고 있어요.");
      else { loadFromLocal(); loadLessonsLocal(""); loadRatingsLocal(); loadTasks(selDateRef.current,"local"); setSync({mode:"local",error:e.message||"노션에 연결하지 못했어요."}); }
    }
    finally{ setLoaded(true); lastLoad.current=Date.now(); }
  };
  const refreshRef=useRef(refresh); refreshRef.current=refresh;

  useEffect(()=>{refresh();},[]);
  useEffect(()=>{if(lifeMode&&sync.mode==="notion")loadLife().catch(()=>setToast("Life 루틴을 불러오지 못했어요. Notion 연결을 확인해 주세요."));},[lifeMode,sync.mode]);
  useEffect(()=>{localStorage.setItem("wr_mode",lifeMode?"life":"work");document.documentElement.dataset.mode=lifeMode?"life":"work";},[lifeMode]);
  useEffect(()=>{if(lifeMode&&sync.mode==="notion")loadModeTasks(selDate,"notion");},[lifeMode,selDate,sync.mode]);

  /* 앱으로 돌아올 때 노션 내용을 다시 불러옵니다 */
  useEffect(()=>{
    const back=()=>{
      if(document.visibilityState!=="visible")return;
      if(Date.now()-lastLoad.current<20000)return;
      refreshRef.current();
    };
    document.addEventListener("visibilitychange",back);
    window.addEventListener("focus",back);
    return()=>{document.removeEventListener("visibilitychange",back);window.removeEventListener("focus",back);};
  },[]);
  useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(""),3800);return()=>clearTimeout(t);},[toast]);
  useEffect(()=>{if(loaded&&sync.mode==="local")LS.set("wr_items",JSON.stringify(items));},[items,loaded,sync.mode]);
  useEffect(()=>{if(loaded&&sync.mode==="local")LS.set("wr_logs",JSON.stringify(logs));},[logs,loaded,sync.mode]);
  useEffect(()=>{if(lessonMode==="local")LS.set("wr_lessons",JSON.stringify(lessons));},[lessons,lessonMode]);
  useEffect(()=>{if(ratingMode==="local")LS.set("wr_ratings",JSON.stringify(ratings));},[ratings,ratingMode]);
  useEffect(()=>{if(sync.mode==="local")LS.set("wr_tasks",JSON.stringify(tasks));},[tasks,sync.mode]);
  syncModeRef.current=sync.mode; selDateRef.current=selDate;
  /* 날짜를 옮기면 그날 할 일을, 화면을 켜 둔 동안엔 1분마다 다시 불러옴 */
  useEffect(()=>{if(sync.mode==="notion")loadTasks(selDate);},[selDate,sync.mode]);
  useEffect(()=>{if(sync.mode==="local"&&bigTasks)LS.set("wr_big",JSON.stringify(bigTasks));},[bigTasks,sync.mode]);
  useEffect(()=>{
    const t=setInterval(()=>{if(document.visibilityState==="visible"){loadTasks(selDateRef.current);loadBig(selDateRef.current);}},60000);
    return()=>clearInterval(t);
  },[]);
  useEffect(()=>{
    if(!loaded||sync.mode!=="notion"||!resRef.current)return;
    LS.set(CACHE_KEY,JSON.stringify({res:resRef.current,logs,lessons:lessonMode==="notion"?lessons:undefined,
      ratings:ratingMode==="notion"?ratings:undefined,savedAt:Date.now()}));
  },[items,logs,lessons,lessonMode,ratings,ratingMode,loaded,sync.mode]);

  const today=toISO(new Date());
  const activeLogs=lifeMode?lifeLogs:logs;
  const workToday=today;
  const selMon=mondayOf(fromISO(selDate)),weekStart=toISO(selMon);
  const weekDates=useMemo(()=>weekDatesFrom(selMon),[weekStart]);
  /* 고른 날짜의 주가 바뀌면 큰 개구리를 다시 불러옴 */
  useEffect(()=>{if(sync.mode==="notion"||sync.mode==="local")loadBig(selDate,sync.mode);},[weekStart,sync.mode]);
  const isLogged=(id,d)=>(activeLogs[d]||[]).includes(id);
  const applyToggle=(id,d)=>{const setter=lifeMode?setLifeLogs:setLogs;return setter(prev=>{
    const day=prev[d]||[];const next=day.includes(id)?day.filter(x=>x!==id):[...day,id];
    const out={...prev,[d]:next};if(!next.length)delete out[d];return out;
  });};
  /* 체크 → 화면 먼저 바꾸고 노션에 기록. 실패하면 되돌림 */
  const toggleLog=async(id,d)=>{
    const wasOn=isLogged(id,d);
    applyToggle(id,d);
    if(sync.mode!=="notion") return;
    if(lifeMode){
      try{
        if(wasOn){const rr=await api(`/api/life-logs?from=${d}&to=${d}`);const row=rr.logs?.find(x=>x.itemId===id);if(row)await api("/api/life-logs",{method:"DELETE",body:JSON.stringify({id:row.id})});}
        else await api("/api/life-logs",{method:"POST",body:JSON.stringify({itemId:id,date:d})});
      }catch(e){applyToggle(id,d);setToast(e.message||"루틴 기록을 저장하지 못했어요.");}
      return;
    }
    const key=`${id}|${d}`;
    const mark={on:!wasOn,at:Date.now(),inflight:true};
    pending.current.set(key,mark);
    try{
      await api("/api/logs",{method:wasOn?"DELETE":"POST",body:JSON.stringify({itemId:id,date:d})});
      mark.inflight=false;
    }catch(e){
      if(pending.current.get(key)===mark)pending.current.delete(key);
      applyToggle(id,d);
      setToast(e.message||"노션에 저장하지 못했어요. 잠시 후 다시 시도해주세요.");
    }
  };
  const weekCount=(id,wd=weekDates)=>wd.reduce((n,d)=>n+(isLogged(id,d)?1:0),0);

  /* 레슨런 추가(여러 줄 한 번에)·삭제 — 화면 먼저 바꾸고 노션에 저장, 실패하면 되돌림
     items: [{ problem, try }] — 한 단위(상황/문제 + 해볼 것)가 노션 한 행 */
  const addLessons=async(items,date)=>{
    const stamp=Date.now();
    const tmps=items.map((it,i)=>({id:`tmp${stamp}_${i}`,date,text:it.problem,try:it.try,tags:extractTags(`${it.problem} ${it.try}`)}));
    setLessons(p=>[...tmps,...p]);
    if(lessonMode!=="notion"){setLessons(p=>p.map(l=>l.id.startsWith(`tmp${stamp}_`)?{...l,id:"l"+l.id.slice(3)}:l));return;}
    try{
      const r=await api("/api/lessons",{method:"POST",body:JSON.stringify({date,items})});
      const saved=Array.isArray(r?.items)?r.items:[];
      setLessons(p=>p.map(l=>{const i=tmps.findIndex(t=>t.id===l.id);if(i<0||!saved[i])return l;
        return {...l,id:saved[i].id,tags:Array.isArray(saved[i].tags)?saved[i].tags:l.tags};}));
    }catch(e){
      setLessons(p=>p.filter(l=>!tmps.some(t=>t.id===l.id)));
      setToast(e.message||"레슨런을 저장하지 못했어요.");
      throw e;
    }
  };
  /* 레슨런 작성 중인 내용 — 날짜별로 기기에 보관 (작성 화면을 닫아도, 앱을 껐다 켜도 남음) */
  const [drafts,setDrafts]=useState(()=>{try{return JSON.parse(LS.get("wr_lesson_drafts")||"{}")||{};}catch{return {};}});
  useEffect(()=>{LS.set("wr_lesson_drafts",JSON.stringify(drafts));},[drafts]);
  /* { cards:[{ id, p: 상황/문제, t: 해볼 것 }] } — 예전 형태 { problems, tries }는 순서대로 짝지어 옮김 */
  const draftOf=(d)=>{
    const v=drafts[d]; if(Array.isArray(v?.cards)) return v;
    if(!v) return {cards:[]};
    const ps=v.problems||[], ts=v.tries||[];
    return {cards:Array.from({length:Math.max(ps.length,ts.length)},(_,i)=>({id:`m${i}`,p:ps[i]||"",t:ts[i]||""}))};
  };
  const filledCards=(v)=>v.cards.filter(c=>c.p.trim()||c.t.trim());
  const setDraftFor=(d,next)=>setDrafts(p=>{const o={...p};const v=typeof next==="function"?next(draftOf(d)):next;
    if(!filledCards(v).length&&v.cards.length<=1)delete o[d];else o[d]=v;return o;});
  /* 작성 화면의 저장 — 바로 노션에 저장하고 작성 중인 내용을 비움 */
  const saveDraft=async(date)=>{
    const items=filledCards(draftOf(date)).map(c=>({problem:c.p.trim(),try:c.t.trim()}));
    if(!items.length) return 0;
    await addLessons(items,date);   // 실패하면 여기서 멈추고 작성 내용은 그대로
    setDraftFor(date,{cards:[]});
    return items.length;
  };
  /* 해볼 것 제안 — 노션에 연결돼 있으면 서버(Claude 또는 규칙), 아니면 기기에서 규칙으로 */
  const suggestTries=async(problems,tries)=>{
    if(sync.mode==="notion"){
      try{const r=await api("/api/suggest",{method:"POST",body:JSON.stringify({problems,tries})});return Array.isArray(r?.suggestions)?r.suggestions:[];}
      catch(e){}
    }
    return suggestTriesByRules(problems,tries);
  };
  const [editorDate,setEditorDate]=useState(null);
  const [reportWeek,setReportWeek]=useState(null);   // 주간 리포트를 연 주의 월요일 (null = 닫힘)   // 레슨런 작성 화면을 연 날짜 (null = 닫힘)
  /* 하루 평점 — 같은 별을 다시 누르면 지움(0) */
  /* 오늘 할 일 추가·수정 — 화면 먼저 바꾸고 노션에 저장, 실패하면 되돌림 */
  const addTask=async(title,priority="")=>{
    const pc=priorities.find(o=>o.name===priority)?.color||"";
    const date=selDate, tmp={id:"tmp"+Date.now(),title,done:false,priority,priorityColor:pc,url:""};
    taskWriteAt.current=Date.now();
    setTasks(p=>({...p,[date]:[...(p[date]||[]),tmp]}));
    if(sync.mode!=="notion") return;
    try{
      const r=await api("/api/tasks",taskRequest({method:"POST",body:JSON.stringify({title,date,...(priority?{priority}:{})})}));
      setTasks(p=>({...p,[date]:(p[date]||[]).map(t=>t.id===tmp.id?r.task:t)}));
    }catch(e){
      setTasks(p=>({...p,[date]:(p[date]||[]).filter(t=>t.id!==tmp.id)}));
      setToast(e.message||"할 일을 추가하지 못했어요.");
    }finally{ taskWriteAt.current=Date.now(); }
  };
  const patchTask=async(id,patch)=>{
    const date=selDate, prev=(tasks[date]||[]).find(t=>t.id===id); if(!prev) return;
    taskWriteAt.current=Date.now();
    setTasks(p=>({...p,[date]:(p[date]||[]).map(t=>t.id===id?{...t,...patch}:t)}));
    if(sync.mode!=="notion"||String(id).startsWith("tmp")) return;
    try{ await api("/api/tasks",taskRequest({method:"PATCH",body:JSON.stringify({id,...patch})})); }
    catch(e){
      setTasks(p=>({...p,[date]:(p[date]||[]).map(t=>t.id===id?prev:t)}));
      setToast(e.message||"노션에 저장하지 못했어요.");
    }finally{ taskWriteAt.current=Date.now(); }
  };

  /* 할 일 내일로 미루기·삭제 — 오늘 목록에서 먼저 빼고, 실패하면 되돌림 */
  const dropTask=async(id,req,doneMsg,moveTo)=>{
    const date=selDate, list0=tasks[date]||[], t=list0.find(x=>x.id===id); if(!t) return;
    taskWriteAt.current=Date.now();
    setTasks(p=>{const o={...p,[date]:(p[date]||[]).filter(x=>x.id!==id)};
      if(moveTo&&o[moveTo])o[moveTo]=[...o[moveTo],{...t,date:moveTo}];return o;});
    setToast(doneMsg);
    if(sync.mode!=="notion"||String(id).startsWith("tmp")) return;
    try{ await api("/api/tasks",taskRequest(req)); }
    catch(e){
      setTasks(p=>{const o={...p,[date]:list0};if(moveTo&&o[moveTo])o[moveTo]=o[moveTo].filter(x=>x.id!==id);return o;});
      setToast(e.message||"노션에 저장하지 못했어요.");
    }finally{ taskWriteAt.current=Date.now(); }
  };
  const moveTaskTomorrow=(t)=>{const d=nextDay(selDate);
    dropTask(t.id,{method:"PATCH",body:JSON.stringify({id:t.id,date:d})},"내일로 옮겼어요",d);};
  /* 관리하기 → 못 한 일(핵심 제외, 체크 안 된 것) 전부 다음 날로 */
  const moveUndone=async(list)=>{
    const date=selDate, d=nextDay(date), ids=new Set(list.map(t=>t.id)), prev=tasks[date]||[];
    taskWriteAt.current=Date.now();
    setTasks(p=>{const o={...p,[date]:(p[date]||[]).filter(t=>!ids.has(t.id))};if(o[d])o[d]=[...o[d],...list.map(t=>({...t,date:d}))];return o;});
    setToast(`${list.length}개를 ${date===today?"내일":"다음 날"}로 옮겼어요`);
    if(sync.mode!=="notion") return;
    try{ for(const t of list) if(!String(t.id).startsWith("tmp")) await api("/api/tasks",taskRequest({method:"PATCH",body:JSON.stringify({id:t.id,date:d})})); }
    catch(e){ setTasks(p=>{const o={...p,[date]:prev};if(o[d])o[d]=o[d].filter(t=>!ids.has(t.id));return o;}); setToast(e.message||"노션에 저장하지 못했어요."); }
    finally{ taskWriteAt.current=Date.now(); }
  };
  const deleteTask=(t)=>dropTask(t.id,{method:"DELETE",body:JSON.stringify({id:t.id})},"삭제했어요");

  /* 큰 개구리 고치기 — 화면(큰 개구리 목록 + 회고용 4주치)을 먼저 바꾸고 노션에 저장, 실패하면 되돌림 */
  const applyBig=(fn)=>{setBigTasks(p=>fn(p||[]));setRangeTasks(p=>p&&[...p.filter(t=>!t.weekly),...fn(p.filter(t=>t.weekly))]);};
  const bigOp=async(fn,req,msg)=>{
    const snapB=bigTasks, snapR=rangeTasks;
    bigWriteAt.current=Date.now(); applyBig(fn); if(msg) setToast(msg);
    if(sync.mode!=="notion"||!req) return null;
    try{ return await api("/api/tasks",taskRequest(req)); }
    catch(e){ setBigTasks(snapB); setRangeTasks(snapR); setToast(e.message||"노션에 저장하지 못했어요."); return null; }
    finally{ bigWriteAt.current=Date.now(); }
  };
  const friOf=(mon)=>toISO(addDays(fromISO(mon),4));
  const addBig=async(title)=>{
    const tmp={id:"tmp"+Date.now(),title,date:friOf(weekStart),done:false,priority:"",priorityColor:"",url:"",weekly:true};
    const r=await bigOp(l=>[...l,tmp],{method:"POST",body:JSON.stringify({title,date:tmp.date,weekly:true})});
    if(r?.task) applyBig(l=>l.map(t=>t.id===tmp.id?{...r.task,weekly:true}:t));
  };
  const patchBig=(t,patch,msg)=>bigOp(l=>l.map(x=>x.id===t.id?{...x,...patch}:x),
    String(t.id).startsWith("tmp")?null:{method:"PATCH",body:JSON.stringify({id:t.id,...patch})},msg);
  /* 이번 주 목표 순서 바꾸기 — 바뀐 목록 전체에 순서를 0,1,2… 로 다시 매김 */
  const moveBig=async(items,t,dir)=>{
    const i=items.findIndex(x=>x.id===t.id), j=i+dir; if(i<0||j<0||j>=items.length) return;
    const next=[...items]; [next[i],next[j]]=[next[j],next[i]];
    for(const [k,x] of next.entries()) if(x.order!==k) await patchBig(x,{order:k});
  };
  const delBig=(t)=>bigOp(l=>l.filter(x=>x.id!==t.id),String(t.id).startsWith("tmp")?null:{method:"DELETE",body:JSON.stringify({id:t.id})},"삭제했어요");
  /* 지난주 못 끝낸 큰 개구리를 이번 주 금요일 마감으로 옮김 */
  const carryBig=async(list)=>{
    const fri=friOf(weekStart);
    for(const t of list) await patchBig(t,{date:fri});
    setToast(`${list.length}개를 이번 주로 가져왔어요`);
  };

  const setRating=async(date,score)=>{
    const prev=ratings[date]||0;
    const apply=(v)=>setRatings(p=>{const o={...p};if(v)o[date]=v;else delete o[date];return o;});
    apply(score);
    if(ratingMode!=="notion") return;
    try{ await api("/api/ratings",{method:"PUT",body:JSON.stringify({date,score})}); }
    catch(e){ apply(prev); setToast(e.message||"평점을 저장하지 못했어요."); }
  };
  const editLesson=async(id,text,tryText="")=>{
    const prev=lessons.find(l=>l.id===id); if(!prev||(prev.text===text&&(prev.try||"")===tryText)) return;
    setLessons(p=>p.map(l=>l.id===id?{...l,text,try:tryText,tags:extractTags(`${text} ${tryText}`)}:l));
    if(lessonMode!=="notion"||String(id).startsWith("tmp")) return;
    try{
      const r=await api("/api/lessons",{method:"PATCH",body:JSON.stringify({id,text,try:tryText})});
      if(Array.isArray(r?.tags)) setLessons(p=>p.map(l=>l.id===id?{...l,tags:r.tags}:l));
    }
    catch(e){ setLessons(p=>p.map(l=>l.id===id?prev:l)); setToast(e.message||"수정하지 못했어요."); }
  };
  /* 레슨런 편집 — 목록에서 누르면 작성 화면과 같은 시트로 엶 */
  const [editingLesson,setEditingLesson]=useState(null);
  const delLesson=async(id)=>{
    const prev=lessons;
    setLessons(p=>p.filter(l=>l.id!==id));
    if(lessonMode!=="notion"||String(id).startsWith("tmp")) return;
    try{ await api("/api/lessons",{method:"DELETE",body:JSON.stringify({id})}); }
    catch(e){ setLessons(prev); setToast(e.message||"삭제하지 못했어요."); }
  };

  /* 항목별 시작일 = 노션 시작일(또는 생성일)과 가장 이른 기록 중 빠른 쪽 */
  const firstLog=useMemo(()=>{
    const out={};
    for(const d of Object.keys(logs).sort())for(const id of logs[d])if(!out[id])out[id]=d;
    return out;
  },[logs]);
  const startOf=(h)=>{
    const a=localISO(h.start),b=firstLog[h.id]||"";
    return a&&b?(a<b?a:b):(a||b);   // 둘 다 모르면 비워둬서 가리지 않음
  };

  const isNotion=sync.mode==="notion";
  const list=sortItems(lifeMode?lifeItems:items);
  const detailItem=detailId?items.find(h=>h.id===detailId)||null:null;
  const curMon=mondayOf(fromISO(today));

  /* ── 페이스: 지난주 같은 요일까지 vs 이번 주 지금까지 ── */
  const paceOf=(list)=>{
    if(!list.length) return null;
    const todayIdx=(fromISO(today).getDay()+6)%7;
    const dayCount=(iso)=>list.reduce((n,h)=>n+(isLogged(h.id,iso)?1:0),0);
    const cumul=(mon)=>{let c=0;return weekDatesFrom(mon).map(d=>(c+=dayCount(d)));};
    const cur=cumul(curMon), prev=cumul(addDays(curMon,-7));
    const now=cur[todayIdx], then=prev[todayIdx];
    const curWeek=weekDatesFrom(curMon);
    const left=(h)=>tgtOf(h)-curWeek.reduce((n,d)=>n+(isLogged(h.id,d)?1:0),0);
    /* 오늘까지의 목표일을 다 채운(페이스대로 가는) 루틴 수 */
    const onTrack=list.filter(h=>{const wc=tgtOf(h)-left(h);return wc>=curWeek.slice(0,todayIdx+1).filter(d=>dueOn(h,d)).length;}).length;
    /* 최고 기록 주 (불러온 1년 안, 이번 주 제외) */
    let best=0,bestMon=null;
    for(let i=1;i<=52;i++){
      const mon=addDays(curMon,-7*i);
      const tot=weekDatesFrom(mon).reduce((n,d)=>n+dayCount(d),0);
      if(tot>best){best=tot;bestMon=toISO(mon);}
    }
    return {todayIdx,cur,prev,now,then,diff:now-then,onTrack,total:list.length,best,bestMon};
  };

  /* ── 항목 하나의 기록 통계 — 회고 목록·상세 페이지가 함께 씀 ──
     칸 상태: full(목표 채운 주의 체크) · part(못 채운 주의 체크) · empty · pre(시작 전) · future
     연속: 목표일(평일·주말·매일) 기준 '일' 단위 */
  const itemStats=(h)=>{
    const t=tgtOf(h), daily=true;   // 목표일이 정해진 루틴이라 연속은 '일'(목표일 기준)
    const yearAgo=toISO(addDays(fromISO(today),-364));
    const startISO=startOf(h)||yearAgo;
    const weekCnt={};
    const cntOf=(mon)=>{const k=toISO(mon);if(weekCnt[k]==null)weekCnt[k]=weekDatesFrom(mon).reduce((n,d)=>n+(isLogged(h.id,d)?1:0),0);return weekCnt[k];};
    const cell=(iso)=>{
      if(iso>today) return "future";
      if(iso<startISO) return "pre";
      if(!isLogged(h.id,iso)) return dueOn(h,iso)?"empty":"off";   // 목표일이 아닌 날은 못 한 날로 보이지 않게
      return cntOf(mondayOf(fromISO(iso)))>=t?"full":"part";
    };
    const days=[]; for(let d=fromISO(startISO>yearAgo?startISO:yearAgo);toISO(d)<=today;d=addDays(d,1)) if(dueOn(h,toISO(d))) days.push(toISO(d));
    const logged=days.filter(d=>isLogged(h.id,d));
    let cur=0,best=0;
    if(daily){
      let run=0; for(const d of days){ run=isLogged(h.id,d)?run+1:0; best=Math.max(best,run); }
      let i=days.length-1; if(i>=0&&days[i]===today&&!isLogged(h.id,days[i])) i--;   // 오늘 아직이면 직전 목표일부터
      while(i>=0&&isLogged(h.id,days[i])){cur++;i--;}
    }else{
      const mons=[]; for(let m=mondayOf(fromISO(days[0]||today));toISO(m)<=today;m=addDays(m,7)) mons.push(m);
      let run=0; for(const m of mons){ run=cntOf(m)>=t?run+1:0; best=Math.max(best,run); }
      let i=mons.length-1; if(i>=0&&cntOf(mons[i])<t) i--;                 // 이번 주 진행 중이면 지난주부터
      while(i>=0&&cntOf(mons[i])>=t){cur++;i--;}
    }
    const wc=cntOf(curMon);
    /* 최근 12주(이번 주 제외, 시작 이후) 중 목표를 채운 주 */
    let ok=0,elig=0; for(let i=1;i<=12;i++){const m=addDays(curMon,-7*i); if(toISO(addDays(m,6))<startISO) continue; elig++; if(cntOf(m)>=t) ok++;}
    return {h,t,daily,unit:daily?"일":"주",cell,cur,best,total:logged.length,startISO,
      wc,weekPct:Math.min(1,wc/t),ok,elig,rate:elig?ok/elig:null,
      records:[...logged].reverse(),todayOn:isLogged(h.id,today),started:startISO<=today};
  };

  /* 하루 평가: 평소엔 할 일 목록 아래 접힌 박스.
     오늘 저녁 6시~자정에는 진행 카드 바로 아래로 올라와 펼쳐짐 (워킹아워 끝나고 잊지 않도록).
     직접 접거나 펼치면 그 날짜에선 그 선택을 따름 */
  const [ratingToggle,setRatingToggle]=useState({});   // { date: true|false }
  const evening=selDate===today&&hour>=18;
  const ratingOpen=ratingToggle[selDate]??evening;
  const ratingCard=(
    <RatingCard key={selDate} score={ratings[selDate]||0} open={ratingOpen}
      lessonCount={lessons.filter(l=>l.date===selDate).length} draft={draftOf(selDate)}
      onToggle={()=>setRatingToggle(t=>({...t,[selDate]:!ratingOpen}))}
      onWrite={()=>setEditorDate(selDate)} onRate={(n)=>setRating(selDate,n)}/>
  );

  /* 선택한 날짜 하루의 진행 */
  const dayList=list.filter(h=>lifeMode?(h.kind==="daily"||h.target>=7||(h.target>=5&&isWorkday(selDate))):dueOn(h,selDate));   // 그날이 목표일인 루틴만
  const dayDone=dayList.filter(h=>isLogged(h.id,selDate)).length;

  const booting=!loaded||sync.mode==="loading";
  const notice = sync.mode==="local"
    ? (sync.error || "노션에 연결하지 못해 이 기기에만 저장되고 있어요.")
    : (isNotion && (staleWarn || ownerWarn)) || "";
  const selD=fromISO(selDate);
  const selWk=weekOfMonth(weekStart);
  const dayLabel=selDate===today?"오늘":`${selD.getMonth()+1}월 ${selD.getDate()}일`;

  /* 주간 회고 — { 월요일: retro } (회고 탭 제목·목록, 오늘 탭 메시지가 함께 씀) */
  const [weekly,setWeekly]=useState(()=>{try{return JSON.parse(LS.get("wr_weekly")||"{}")||{};}catch{return {};}});
  const [weeklyLoading,setWeeklyLoading]=useState(false);
  /* 내비게이션 — iOS처럼 큰 제목 + 위쪽 막대(스크롤하면 작은 제목) + 아래 탭 막대 */
  const [scrolled,setScrolled]=useState(false);
  useEffect(()=>{const on=()=>setScrolled(window.scrollY>44);on();window.addEventListener("scroll",on,{passive:true});return()=>window.removeEventListener("scroll",on);},[]);
  const title=tab==="todo"?(selDate===today?"오늘":`${selD.getMonth()+1}월 ${selD.getDate()}일`):tab==="lessons"?"레슨런":tab==="retro"?"회고":"통계";
  const fullDate=`${selD.getMonth()+1}월 ${selD.getDate()}일 ${wdOf(selDate)}요일`;
  const curWk=weekOfMonth(toISO(curMon));
  const subtitle=tab==="todo"?(selDate===today?fullDate:`${wdOf(selDate)}요일`)
    :tab==="lessons"?(lessonMode==="loading"?"\u00a0":`모두 ${lessons.length}개`)
    :tab==="retro"?(weeklyLoading&&!Object.keys(weekly).length?"\u00a0":`모두 ${Object.keys(weekly).length}개`):`${curWk.m}월 ${curWk.w}주차`;
  const dayNav=tab==="todo"&&(
    <div className="nav-actions">
      {selDate!==today&&<button className="btn txt" onClick={()=>setSelDate(today)}>오늘</button>}
      <button className="btn nav-ico" aria-label="이전 날" onClick={()=>setSelDate(prevDay(selDate))}><Chevron dir="l"/></button>
      <button className="btn nav-ico" aria-label="다음 날" disabled={nextDay(selDate)>today}
        onClick={()=>{const n=nextDay(selDate);if(n<=today)setSelDate(n);}}><Chevron dir="r"/></button>
    </div>
  );
  /* 레슨런 탭 — 새로 쓰기는 위쪽 막대 오른쪽 + (오늘 날짜로) */
  const lessonNav=tab==="lessons"&&(
    <div className="nav-actions">
      <button className="btn nav-ico" aria-label="레슨런 쓰기" onClick={()=>setEditorDate(workToday)}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg>
      </button>
    </div>
  );
  /* 회고 탭 — 새로 쓰기는 위쪽 막대 오른쪽 + (지금 쓸 주: 금~일 이번 주, 월~목 지난주) */
  const retroNav=tab==="retro"&&(
    <div className="nav-actions">
      <button className="btn nav-ico" aria-label="주간 회고 쓰기" onClick={()=>openWeekly(reportMon)}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/></svg>
      </button>
    </div>
  );
  const dbLink=(id)=>id?`https://www.notion.so/${String(id).replace(/-/g,"")}`:"";

  /* 회고 요약 카드에 들어갈 이번 주 숫자 */
  const thisWeek=weekDatesFrom(curMon);
  const pace=paceOf(list);
  /* 요약 막대 = 최근 7일, 오늘이 맨 오른쪽 — 건강 앱처럼 */
  const recent7=[today];
  while(recent7.length<7) recent7.unshift(prevDay(recent7[0]));
  const dayChecks=recent7.map(d=>list.filter(h=>isLogged(h.id,d)).length);
  const weekRatings=thisWeek.map(d=>d>today?null:(ratings[d]||0));
  const rated=weekRatings.filter(v=>v);
  const ratingAvg=rated.length?(rated.reduce((a,b)=>a+b,0)/rated.length):null;

  /* 할 일 대시보드 — 4주치 과업에, 오늘 탭에서 불러온(더 최신인) 날짜별 목록을 덮어씀 */
  const rangeFrom=toISO(addDays(curMon,-21)), rangeTo=toISO(addDays(curMon,6));
  const allTasks=(()=>{
    const fresh=Object.entries(tasks).filter(([d])=>d>=rangeFrom&&d<=rangeTo);
    const freshDates=new Set(fresh.map(([d])=>d));
    return [...(rangeTasks||[]).filter(t=>!freshDates.has(t.date)),...fresh.flatMap(([d,ts])=>ts.map(t=>({...t,date:d})))]
      .filter(t=>t.priority!=="폐기"&&!t.weekly);
  })();
  const tasksLoading=isNotion&&rangeTasks==null;
  /* 큰 개구리 — 회고용 4주치와 오늘 탭에서 불러온 것을 합침(오늘 탭 쪽이 최신) */
  const bigAll=(()=>{const m=new Map();(rangeTasks||[]).filter(t=>t.weekly).forEach(t=>m.set(t.id,t));(bigTasks||[]).forEach(t=>m.set(t.id,t));return [...m.values()];})();
  /* 순서(order)가 있으면 그 순서로, 없으면 만든 순서 그대로 */
  const bigOfWeek=(mon)=>{const sun=toISO(addDays(fromISO(mon),6));
    return bigAll.map((t,i)=>({t,i})).filter(({t})=>t.date>=mon&&t.date<=sun)
      .sort((a,b)=>(a.t.order??1e9+a.i)-(b.t.order??1e9+b.i)).map(({t})=>t);};
  const bigCur=bigOfWeek(toISO(curMon));
  const weekTaskList=allTasks.filter(t=>t.date>=toISO(curMon)&&t.date<=rangeTo);
  const wkStat=taskStats(weekTaskList);
  /* 이번 주 한 일 — 끝낸 과업(이번 주 목표 포함), 폐기한 것은 뺌. 막대는 최근 7일 날마다 끝낸 수 */
  const isDropped=(t)=>t.priority==="폐기"||/^\(폐기\)/.test(t.title||"");
  const doneOfWeek=(mon)=>{const sun=toISO(addDays(fromISO(mon),6));
    return [...allTasks.filter(t=>t.date>=mon&&t.date<=sun&&t.done&&!isDropped(t)),...bigOfWeek(mon).filter(t=>t.done&&!isDropped(t)).map(t=>({...t,big:true}))]
      .sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0);};
  const weekDone=doneOfWeek(toISO(curMon));
  const doneByDay=recent7.map(d=>allTasks.filter(t=>t.date===d&&t.done&&!isDropped(t)).length);

  /* 주간 리포트 — 금·토·일엔 이번 주, 월~목엔 지난주 */
  const reportMon=toISO([5,6,0].includes(fromISO(today).getDay())?curMon:addDays(curMon,-7));
  const weekReportData=(mon)=>{
    const ds=weekDatesFrom(fromISO(mon)), sun=ds[6];
    const ls=lessons.filter(l=>l.date>=mon&&l.date<=sun).sort((a,b)=>a.date<b.date?-1:1);
    const core=taskStats(allTasks.filter(t=>t.date>=mon&&t.date<=sun)).core;
    const rs=ds.map(d=>ratings[d]).filter(Boolean);
    const wk=weekOfMonth(mon);
    /* 루틴 회고 — 루틴마다 이번 주 횟수, 지난주 대비, 연속으로 채운 주 */
    const lastDay=sun<today?sun:today;
    const cnt=(h,m)=>weekDatesFrom(fromISO(m)).reduce((n,d)=>n+(isLogged(h.id,d)?1:0),0);
    const routines=list.filter(h=>(startOf(h)||"")<=sun).map(h=>{
      const t=tgtOf(h), c=cnt(h,mon), prevMon=toISO(addDays(fromISO(mon),-7)), pc=cnt(h,prevMon);
      let streak=0; for(let i=0;i<12;i++){const m=toISO(addDays(fromISO(mon),-7*i)); if(cnt(h,m)>=t) streak++; else break;}
      const dueSoFar=ds.filter(d=>d<=lastDay&&dueOn(h,d)).length;
      const days=ds.filter(d=>dueOn(h,d)).map(d=>({d,on:isLogged(h.id,d),future:d>today}));
      const fresh=!Object.keys(logs).some(d=>d<mon&&(logs[d]||[]).includes(h.id));   // 이번 주에 처음 기록을 시작한 루틴
      return {id:h.id,name:h.name,t,c,pc,streak,dueSoFar,days,fresh};
    });
    const coreByDay={}; ds.forEach(d=>{const c=allTasks.filter(t=>t.date===d&&t.priority==="핵심");if(c.length)coreByDay[d]={done:c.filter(t=>t.done).length,total:c.length};});
    return {mon,label:`${wk.m}월 ${wk.w}주차`,lessons:ls,big:bigOfWeek(mon),core,routines,coreByDay};
  };
  const lastMon=toISO(addDays(curMon,-7));
  /* 주간 회고 — 쓰는 주는 주간 리포트와 같음(금~일 이번 주, 월~목 지난주). 노션 '주간 회고' DB에 한 주 한 행 */
  useEffect(()=>{LS.set("wr_weekly",JSON.stringify(weekly));},[weekly]);
  useEffect(()=>{
    if(!isNotion) return;
    /* 모든 주간 회고를 한 번에 — 회고 탭 목록, 지금 주 쓰기/보기, 오늘 탭 '지난주의 내가 보낸 메시지'가 함께 씀 */
    let alive=true; setWeeklyLoading(true);
    api("/api/weekly").then(r=>{if(!alive||!Array.isArray(r?.retros))return;
      const m={};for(const x of r.retros)if(x.week&&!m[x.week])m[x.week]=x;setWeekly(m);},()=>{})
      .finally(()=>{if(alive)setWeeklyLoading(false);});
    return()=>{alive=false;};
  },[isNotion]);
  /* 열려 있는 주간 회고의 주 — 비어 있으면 지금 쓸 주 */
  const [weeklyMon,setWeeklyMon]=useState(null);
  const openWeekly=(mon)=>{setWeeklyMon(mon);openSub("weekly");};
  const [msgOpen,setMsgOpen]=useState(false);
  const lastMsg=(weekly[lastMon]?.next||"").trim();
  const [weeklyDrafts,setWeeklyDrafts]=useState(()=>{try{return JSON.parse(LS.get("wr_weekly_drafts")||"{}")||{};}catch{return {};}});
  useEffect(()=>{LS.set("wr_weekly_drafts",JSON.stringify(weeklyDrafts));},[weeklyDrafts]);
  const saveWeekly=async(mon,form)=>{
    const prev=weekly[mon];
    setWeekly(p=>({...p,[mon]:{...(prev||{}),week:mon,...form}}));
    if(isNotion){
      try{const r=await api("/api/weekly",{method:"PUT",body:JSON.stringify({week:mon,...form})});if(r?.retro)setWeekly(p=>({...p,[mon]:r.retro}));}
      catch(e){setWeekly(p=>{const o={...p};if(prev)o[mon]=prev;else delete o[mon];return o;});setToast(e.message||"주간 회고를 저장하지 못했어요.");throw e;}
    }
    setWeeklyDrafts(p=>{const o={...p};delete o[mon];return o;});
    setToast("주간 회고를 저장했어요");
  };
  /* 일요일엔 '주간 회고 쓰기'를 그날의 개구리(핵심)로 자동 생성 — 오늘 목록을 노션에서 받은 뒤, 같은 이름이 없고
     이 기기에서 그 일요일에 아직 시도하지 않았을 때만(지우면 다시 안 생김) */
  useEffect(()=>{
    if(!isNotion||fromISO(today).getDay()!==0) return;
    const list=tasks[today]; if(!Array.isArray(list)) return;
    if(LS.get("wr_weekly_frog")===today) return;
    LS.set("wr_weekly_frog",today);
    if(list.some(t=>t.title===WEEKLY_FROG)) return;
    const core=priorities.find(o=>o.name==="핵심");
    const tmp={id:"tmp"+Date.now(),title:WEEKLY_FROG,done:false,priority:core?"핵심":"",priorityColor:core?.color||"",url:""};
    taskWriteAt.current=Date.now();
    setTasks(p=>({...p,[today]:[...(p[today]||[]),tmp]}));
    api("/api/tasks",taskRequest({method:"POST",body:JSON.stringify({title:WEEKLY_FROG,date:today,...(core?{priority:"핵심"}:{})})}))
      .then(r=>setTasks(p=>({...p,[today]:(p[today]||[]).map(t=>t.id===tmp.id?r.task:t)})),
        ()=>setTasks(p=>({...p,[today]:(p[today]||[]).filter(t=>t.id!==tmp.id)})))
      .finally(()=>{taskWriteAt.current=Date.now();});
  },[isNotion,today,tasks[today],priorities]);
  /* 그 주 회고가 저장돼 있으면 그 주 일요일의 '주간 회고 쓰기'를 먹은 개구리로 (자동 처리는 과업마다 한 번 — 직접 체크를 풀면 그대로 둠) */
  const frogAutoDone=useRef(new Set());
  useEffect(()=>{
    if(!isNotion) return;
    for(const mon of [reportMon,lastMon]){
      if(!weekly[mon]) continue;
      const sun=toISO(addDays(fromISO(mon),6));
      const t=(tasks[sun]||[]).find(x=>x.title===WEEKLY_FROG&&!x.done&&!String(x.id).startsWith("tmp"));
      if(!t||frogAutoDone.current.has(t.id)) continue;
      frogAutoDone.current.add(t.id);
      taskWriteAt.current=Date.now();
      setTasks(p=>({...p,[sun]:(p[sun]||[]).map(x=>x.id===t.id?{...x,done:true}:x)}));
      api("/api/tasks",taskRequest({method:"PATCH",body:JSON.stringify({id:t.id,done:true})}))
        .catch(()=>setTasks(p=>({...p,[sun]:(p[sun]||[]).map(x=>x.id===t.id?{...x,done:false}:x)})))
        .finally(()=>{taskWriteAt.current=Date.now();});
    }
  },[isNotion,weekly,tasks,reportMon,lastMon]);
  /* 참고 — 그 주 기록 (회고 쓰기 화면 맨 위 타일과 참고 모달) */
  const weeklyRef=(mon)=>{
    const r=weekReportData(mon), ds=weekDatesFrom(fromISO(mon));
    const rated=ds.map(d=>({d,v:ratings[d]||0}));
    const rs=rated.filter(x=>x.v);
    return {...r,done:doneOfWeek(mon),ratingDays:rated,ratingAvg:rs.length?rs.reduce((a,b)=>a+b.v,0)/rs.length:null,
      checks:r.routines.reduce((n,x)=>n+x.c,0)};
  };
  const reportHas=lessons.some(l=>l.try&&l.date>=reportMon&&l.date<=toISO(addDays(fromISO(reportMon),6)));

  return (
    <div className={"app"+(lifeMode?" life-mode":"")}>
      <style>{CSS}</style>
      <header className={"navbar"+(scrolled?" scrolled":"")}>
        <div className="navbar-in">
          <button className="btn mode-switch" onClick={()=>setLifeMode(v=>!v)} aria-label={`Switch to ${lifeMode?"Work":"Life"} mode`}>{lifeMode?"Life":"Work"}</button>
          <span className="nav-title" aria-hidden={!scrolled}>{title}</span>
          <div style={{justifySelf:"end"}}>{dayNav}{lessonNav}{retroNav}</div>
        </div>
      </header>

      <main className="wrap">
        <h1 className="large-title">{title}</h1>
        <p className="subtitle">{subtitle}</p>
        {notice&&<div className="banner" role="status">{notice}</div>}

        {booting&&<LoadingView/>}

        {!booting&&tab==="todo"&&(
          <div className="fade">
            {evening&&<div style={{marginTop:18}}>{ratingCard}</div>}

            {/* 이번 주 큰 개구리 — 이번 주 안에 반드시 끝낼 일 (최대 3개, 금요일 마감) */}
            {!lifeMode&&<BigFrogs items={bigTasks?bigOfWeek(weekStart):[]} loading={bigTasks==null&&(isNotion||sync.mode==="loading")}
              carry={bigTasks?bigOfWeek(toISO(addDays(selMon,-7))).filter(t=>!t.done):[]}
              onAdd={addBig} onToggle={(t)=>patchBig(t,{done:!t.done})} onRename={(t,title)=>patchBig(t,{title})}
              onMove={moveBig} onDelete={delBig} onCarry={carryBig}/>}

            {/* 오늘 할 일 — 그날 마감인 구체적인 과업 (노션 과업 DB와 동기화) */}
            <TasksSection title={lifeMode?"일상 할 일":"할 일"} tasks={tasks[selDate]||[]} err={isNotion?tasksErr:""} onAdd={addTask}
              onOpenWeekly={()=>{setTab("retro");openWeekly(reportMon);}}
              loading={isNotion&&tasks[selDate]===undefined&&!tasksErr}
              priorities={isNotion?priorities:PRIOS.map((name,i)=>({name,color:["red","yellow","green","default"][i]}))}
              onPriority={(t,name)=>{const src=isNotion?priorities:PRIOS.map((n,i)=>({name:n,color:["red","yellow","green","default"][i]}));
                patchTask(t.id,{priority:name,priorityColor:src.find(o=>o.name===name)?.color||""});}}
              dbUrl={isNotion?dbLink(tasksDb):""}
              onToggle={(t)=>patchTask(t.id,{done:!t.done})} onRename={(t,title)=>patchTask(t.id,{title})}
              onTomorrow={moveTaskTomorrow} onDelete={deleteTask}
              onDuplicate={(t)=>{addTask(t.title,t.priority||"");setToast("복제했어요");}}
              onPin={(t)=>patchTask(t.id,{pinned:!t.pinned})}
              onMove={async(g,t,dir)=>{const i=g.findIndex(x=>x.id===t.id),j=i+dir;if(i<0||j<0||j>=g.length)return;
                const next=[...g];[next[i],next[j]]=[next[j],next[i]];
                for(const [k,x] of next.entries()) if(x.order!==k) await patchTask(x.id,{order:k});}}
              onMoveUndone={moveUndone}/>

            {/* 매일 루틴 — 생산성을 위해 매일 지키는 습관 */}
            {(lifeMode||list.length>0)&&
              <section className="group">
                <div className="group-head">
                  <h2>루틴</h2>
                  <span className="group-side">
                    {dayList.length>0&&<span className="num">{dayDone}/{dayList.length}</span>}
                    {/* 루틴 추가·수정은 노션 DB에서 */}
                    {(lifeMode?lifeItemsDb:itemsDb)&&<a className="btn txt" href={dbLink(lifeMode?lifeItemsDb:itemsDb)} target="_blank" rel="noopener noreferrer">관리하기</a>}
                  </span>
                </div>
                <div className="cells">
                  {dayList.length===0&&<div className="cell"><div className="cell-body"><span className="cell-sub" style={{margin:0}}>오늘은 쉬는 날이에요</span></div></div>}
                  {dayList.map(h=>{
                    const on=isLogged(h.id,selDate),wc=weekCount(h.id),t=tgtOf(h);
                    return(
                      <div key={h.id} className="cell tap" role="checkbox" aria-checked={on} tabIndex={0}
                        onClick={()=>toggleLog(h.id,selDate)}
                        onKeyDown={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();toggleLog(h.id,selDate);}}}>
                        <CheckBox on={on}/>
                        <div className="cell-body">
                          <div className="cell-main">
                            <div className={"cell-title"+(on?" done":"")}>{h.name}</div>
                            <div className="cell-sub">{freqLabel(h)}</div>
                          </div>
                          <span className={"cell-value num"+(wc>=t?" met":"")}>{Math.min(wc,t)}/{t}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="group-foot">오른쪽 숫자는 이번 주에 체크한 횟수예요.</p>
              </section>}

            {!evening&&<div style={{marginTop:26}}>{ratingCard}</div>}
            {/* 지난주 회고에 적은 '다음 주에 해볼 것' — 맨 아래 작은 버튼, 누르면 메시지 */}
            {lastMsg&&<div className="msg-entry-wrap">
              <button className="btn msg-entry" onClick={()=>setMsgOpen(true)}>
                <Icon name="mail" size={15}/>지난주의 내가 보낸 메시지</button></div>}
          </div>
        )}

        {!booting&&tab==="stats"&&(
          <div className="fade summary">
            {/* 개구리 먹기 — 큰 개구리(이번 주 목표)와 작은 개구리(그날의 핵심 과업)를 한 카드에 */}
            <FrogCard big={bigCur} core={wkStat.core} loading={tasksLoading} onOpen={()=>openSub("tasks")}/>
            <SummaryCard icon="check" color="var(--blue)" title="루틴" meta="이번 주" onOpen={()=>openSub("routine")}
              value={pace?pace.now:0} unit="회" bars={dayChecks} max={Math.max(list.length,1)} hi={6}/>
            <SummaryCard icon="done" color="var(--green)" title="한 일" meta="이번 주" loading={tasksLoading} onOpen={()=>openSub("done")}
              value={weekDone.length} unit="개" bars={doneByDay} max={Math.max(...doneByDay,1)} hi={6}/>
            <SummaryCard icon="star" color="var(--orange)" title="하루 평점" loading={ratingMode==="loading"} meta="이번 주" onOpen={()=>openSub("rating")}
              value={ratingAvg==null?null:ratingAvg.toFixed(1)} unit="점" empty="아직 없어요" stars={ratingAvg}/>
          </div>
        )}

        {!booting&&tab==="lessons"&&(
          <div className="fade">
            {lessonNote&&<div className="banner">{lessonNote}</div>}
            {lessonMode==="loading"?<SkeletonList rows={4} tall/>
              :<LessonsList lessons={lessons} today={today} onOpen={setEditingLesson}/>}
          </div>
        )}

        {!booting&&tab==="retro"&&(
          <div className="fade">
            {lessonMode!=="loading"&&reportHas&&
              <button className="btn rp-entry" onClick={()=>setReportWeek(reportMon)}>
                <span className="rp-entry-k">주간 리포트</span>
                <span className="rp-entry-t">{weekReportData(reportMon).label} 해볼 것 돌아보기</span>
                <span className="rp-entry-go" aria-hidden="true"><Chevron size={16}/></span>
              </button>}
            <RetroList weekly={weekly} loading={weeklyLoading&&!Object.keys(weekly).length} cur={reportMon}
              curLabel={weekReportData(reportMon).label} drafting={!!weeklyDrafts[reportMon]} onOpen={openWeekly}/>
          </div>
        )}
      </main>

      <nav className="tabbar" role="tablist" aria-label="화면">
        {[["todo","오늘","check"],["stats","통계","chart"],["lessons","레슨런","bulb"],["retro","회고","pencil"]].map(([k,l,ic])=>(
          <button key={k} role="tab" aria-selected={tab===k} className={"btn tab"+(tab===k?" on":"")}
            onClick={()=>{setTab(k);window.scrollTo({top:0});}}>
            <Icon name={ic} size={25}/><span>{l}</span>
          </button>
        ))}
      </nav>

      {subView==="routine"&&
        <SubPage title="루틴" onBack={goBack}>
          <PaceCard p={pace}/>
            {(lifeMode||list.length>0)&&
            <section className="group">
              <div className="group-head small"><h2>최근 3주 루틴 기록</h2></div>
              <div className="cells">
                {list.map(h=><ItemRow key={h.id} st={itemStats(h)} today={today} onOpen={()=>openDetail(h.id)}/>)}
              </div>
            </section>}
        </SubPage>}
      {subView==="tasks"&&
        <SubPage title="개구리" onBack={goBack}>
          <TaskDashboard tasks={allTasks} big={bigCur} loading={tasksLoading} today={today} curMon={curMon}/>
        </SubPage>}
      {subView==="weekly"&&(()=>{const wm=weeklyMon||reportMon;return(
        <WeeklyRetro key={wm} mon={wm} saved={weekly[wm]} loading={weeklyLoading&&!weekly[wm]} backLabel={tab==="todo"?"오늘":tab==="stats"?"통계":"회고"}
          draft={weeklyDrafts[wm]} setDraft={(v)=>setWeeklyDrafts(p=>({...p,[wm]:v}))}
          refData={weeklyRef(wm)} mode={sync.mode} today={today} allTasks={allTasks}
          onClose={goBack} onSave={async(form)=>{await saveWeekly(wm,form);goBack();}}/>);})()}
      {subView==="done"&&
        <SubPage title="한 일" onBack={goBack}>
          <WorkLog items={weekDone} loading={tasksLoading} mode={sync.mode} today={today}
            label={(()=>{const w=weekOfMonth(toISO(curMon));return `${w.m}월 ${w.w}주차`;})()}/>
        </SubPage>}
      {subView==="rating"&&
        <SubPage title="하루 평점" onBack={goBack}>
          {ratingMode==="loading"?<SkeletonList card rows={4}/>:<>
            <RatingTrend ratings={ratings} today={today}/>
            <RatingHistory ratings={ratings} today={today}/></>}
        </SubPage>}
      {detailItem&&<ItemDetail st={itemStats(detailItem)} today={today} isNotion={isNotion}
        backLabel={subView==="routine"?"루틴":"통계"} onClose={goBack}/>}
      {editorDate&&<LessonEditor dateLabel={`${fromISO(editorDate).getMonth()+1}월 ${fromISO(editorDate).getDate()}일 ${wdOf(editorDate)}요일`}
        draft={draftOf(editorDate)} setDraft={(v)=>setDraftFor(editorDate,v)} suggest={suggestTries} onClose={()=>setEditorDate(null)}
        onSave={async()=>{const d=editorDate;const n=await saveDraft(d);setEditorDate(null);
          /* 금요일 레슨런을 마치면 그 주 리포트를 바로 보여 줌 */
          if(n&&fromISO(d).getDay()===5) setReportWeek(toISO(mondayOf(fromISO(d))));
          else if(n) setToast("레슨런을 저장했어요");}}/>}
      {reportWeek&&<WeeklyReport {...weekReportData(reportWeek)} mode={sync.mode} onClose={()=>setReportWeek(null)}/>}
      {editingLesson&&<LessonEditSheet lesson={editingLesson} suggest={suggestTries} onClose={()=>setEditingLesson(null)} onAdd={addLessons}
        onSave={async(text,tryText)=>{await editLesson(editingLesson.id,text,tryText);setEditingLesson(null);}}
        onDelete={()=>{delLesson(editingLesson.id);setEditingLesson(null);setToast("레슨런을 삭제했어요");}}/>}
      {msgOpen&&lastMsg&&<MessageSheet from={weekReportData(lastMon).label} text={lastMsg} onClose={()=>setMsgOpen(false)}/>}
      {toast&&<div className="toast fade" role="status">{toast}</div>}
    </div>
  );
}

/* ── 회고 하위 화면 — 푸시된 화면처럼 왼쪽 위 '‹ 회고' ── */
function SubPage({title,onBack,children}){
  useEffect(()=>{const esc=(e)=>{if(e.key==="Escape")onBack();};document.addEventListener("keydown",esc);return()=>document.removeEventListener("keydown",esc);},[onBack]);
  return(
    <div role="dialog" aria-modal="true" aria-label={title} className="sheet push" style={{zIndex:80}}>
      <header className="navbar scrolled">
        <div className="navbar-in">
          <button className="btn glass-ico" onClick={onBack} aria-label="통계로 돌아가기"><Chevron dir="l" size={20}/></button>
          <span className="nav-title">{title}</span>
          <span/>
        </div>
      </header>
      <div className="wrap" style={{paddingTop:6}}>{children}</div>
    </div>
  );
}

/* ── 회고 요약 카드 (건강 앱 요약처럼) — 제목·시점 | 큰 값 + 작은 막대 ── */
/* bars: 최근 7일 값, hi: 오늘 칸 — 그 칸만 카드 색, 나머지는 회색 (건강 앱처럼)
   stars: 0~5 평균 — 막대 대신 별 다섯 개를 평균만큼 채움 */
function SummaryCard({icon,color,title,meta,onOpen,value,unit,empty,bars,max,hi,stars,frogs,big,quote,foot,loading,done}){
  if(loading) return(
    <div className="btn sum-card" aria-busy="true" aria-label={`${title} 불러오는 중`}>
      <div className="sum-head"><span className="sum-title" style={{color}}><Icon name={icon} size={19}/>{title}</span></div>
      <div className="sum-body">
        <div style={{flex:1}}><div className="sk" style={{height:32,width:96}}/><div className="sk" style={{height:14,width:150,marginTop:10}}/></div>
        <div className="sk" style={{height:44,width:96,borderRadius:8}}/>
      </div>
    </div>
  );
  return(
    <button className="btn sum-card" onClick={onOpen} aria-label={`${title} 자세히 보기`}>
      <div className="sum-head">
        <span className="sum-title" style={{color}}><Icon name={icon} size={19}/>{title}</span>
        <span className="sum-meta">{meta}<Chevron size={15}/></span>
      </div>
      <div className="sum-body">
        <div style={{minWidth:0,flex:1}}>
          {quote&&<p className="sum-quote">{quote}</p>}
          {value!=null
            ? <div className="sum-value"><span className="num">{value}</span>{unit&&<small>{unit}</small>}
                {done&&<span className="sum-ok" aria-label="모두 달성"><svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.3 5.8 10 11 4.2" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg></span>}</div>
            : empty&&<div className="sum-empty">{empty}</div>}
          {foot&&<div className="sum-foot">{foot}</div>}
        </div>
        {bars&&
          <svg className="sum-bars" viewBox="0 0 96 56" width="96" height="56" aria-hidden="true">
            {bars.map((v,i)=>{const h=v==null?0:Math.max(6,52*v/max);
              const step=96/bars.length, w=Math.min(14,step*.68);
              return <rect key={i} x={i*step+(step-w)/2} y={56-h} width={w} height={h} rx="2.5" fill={i===hi?color:"var(--gray4)"}/>;})}
          </svg>}
        {/* frogs: 이번 주 먹은 개구리 수 — 먹은 것만, 고정 영역 안에서 5마리마다 줄을 늘림 */}
        {frogs!=null&&<FrogPile n={frogs}/>}
        {/* big: 큰 개구리 — 최대 3마리를 크게, 먹은 것은 초록 채움 */}
        {big?.length>0&&<span className="big-pile" aria-hidden="true">
          {big.map((t,i)=><span key={t.id} className="frog-pop" style={{animationDelay:`${i*80}ms`}}><Frog eaten={t.done} size={30}/></span>)}</span>}
        {stars!=null&&
          <span className="sum-stars" role="img" aria-label={`별 5개 중 ${stars.toFixed(1)}개`}>
            {[0,1,2,3,4].map(i=>{const f=Math.max(0,Math.min(1,stars-i));return(
              <span key={i} className="sum-star"><StarSvg size={20}/>
                {f>0&&<span className="sum-star-fill" style={{width:`${f*100}%`,color}}><StarSvg size={20}/></span>}</span>);})}
          </span>}
      </div>
    </button>
  );
}

/* ── 뼈대(스켈레톤) — 불러오는 동안 실제 줄과 같은 높이로 자리를 잡아 둠 (내용이 들어와도 화면이 밀리지 않게) ── */
function SkeletonCell({check,w=60,tall}){
  return(
    <div className="cell" aria-hidden="true">
      {check&&<span className="sk" style={{width:22,height:22,borderRadius:7,flex:"0 0 auto"}}/>}
      <div className="cell-body" style={{padding:tall?"14px 16px 14px 0":undefined}}>
        <div style={{flex:1}}>
          <div className="sk" style={{height:15,width:`${w}%`}}/>
          {tall&&<div className="sk" style={{height:13,width:`${Math.max(30,w-25)}%`,marginTop:9}}/>}
        </div>
      </div>
    </div>
  );
}
function SkeletonList({rows=3,tall,card}){
  return(
    <div role="status" aria-label="불러오는 중">
      {card&&<div className="card"><div className="sk" style={{height:15,width:90}}/><div className="sk" style={{height:30,width:70,marginTop:14}}/>
        <div className="sk" style={{height:72,marginTop:14,borderRadius:8}}/></div>}
      <section className="group">
        <div className="group-head small"><div className="sk" style={{height:13,width:70}}/></div>
        <div className="cells">{Array.from({length:rows},(_,i)=><SkeletonCell key={i} tall={tall} w={[72,56,80,64][i%4]}/>)}</div>
      </section>
    </div>
  );
}

/* ── 할 일 대시보드 ── 이번 주 핵심 과업을 다 끝냈는지, 우선순위별 몇 개 중 몇 개, 남은 핵심·높음, 최근 4주 */
const PRIOS=["핵심","높음","보통","Backlog"];
function taskStats(list){
  const by=(name)=>{const ts=list.filter(t=>(PRIOS.includes(t.priority)?t.priority:"")===name);
    return {name,total:ts.length,done:ts.filter(t=>t.done).length,color:ts.find(t=>t.priorityColor)?.priorityColor||"default"};};
  const groups=[...PRIOS,""].map(by).filter(g=>g.total);
  return {total:list.length,done:list.filter(t=>t.done).length,groups,core:by("핵심")};
}
function TaskDashboard({tasks,big=[],loading,today,curMon,noHistory}){
  if(loading) return <SkeletonList card rows={4}/>;
  const monISO=toISO(curMon), friISO=toISO(addDays(curMon,6));
  const week=tasks.filter(t=>t.date>=monISO&&t.date<=friISO);
  const st=taskStats(week);
  const allDone=st.core.total>0&&st.core.done===st.core.total;
  const days=weekDatesFrom(curMon).filter(d=>d<=today).reverse()
    .map(d=>{const list=week.filter(t=>t.date===d&&t.priority==="핵심");return {date:d,list,done:list.filter(t=>t.done).length};})
    .filter(d=>d.list.length);
  const weeks=[3,2,1,0].map(i=>{const m=addDays(curMon,-7*i),a=toISO(m),b=toISO(addDays(m,6));
    return {a,cur:i===0,st:taskStats(tasks.filter(t=>t.date>=a&&t.date<=b))};}).reverse();
  const dLabel=(iso)=>{const x=fromISO(iso);return iso===today?"오늘":`${x.getMonth()+1}월 ${x.getDate()}일 ${wdOf(iso)}요일`;};
  return(<>
    {big.length>0&&
      <section className="group" style={{marginTop:12}}>
        <div className="group-head small"><h2>이번 주 목표</h2><span className="group-side num">{big.filter(t=>t.done).length}/{big.length}</span></div>
        <div className="cells">
          {big.map((t,i)=>(
            <div key={t.id} className="cell"><span className="frog-pop" style={{animationDelay:`${i*80}ms`,flex:"0 0 auto"}}><Frog eaten={t.done} size={26}/></span>
              <div className="cell-body"><span className={"cell-title"+(t.done?" done":"")}>{t.title}</span></div></div>))}
        </div>
      </section>}
    <div className="card">
      <div className="card-head" style={{color:"var(--green)"}}><Icon name="frog" size={16}/>이번 주 작은 개구리</div>
      {st.core.total
        ? <>
            <div className="value"><span className="num">{allDone?"다 먹었어요":`${st.core.done}/${st.core.total}`}</span>
              {!allDone&&<small>먹음</small>}</div>
            {/* 자세히 보기에선 남은 개구리(회색 선)도 함께 — 먹은 것부터 한 마리씩 좌르륵 */}
            <div className="frog-row" aria-hidden="true">
              {Array.from({length:st.core.total},(_,i)=><span key={i} className="frog-pop" style={{animationDelay:`${i*45}ms`}}><Frog eaten={i<st.core.done} size={26}/></span>)}</div>
          </>
        : <div className="value"><span className="num">없어요</span></div>}
    </div>

    {/* 핵심 과업은 그날그날 달성 여부를 기록 — 날짜마다 그날의 개구리 (높음·보통·낮음은 언젠가 해내면 되는 일이라 회고에서 빼요) */}
    {days.length>0&&
      <section className="group">
        <div className="group-head small"><h2>날짜별 개구리</h2></div>
        <div className="cells">
          {days.map(d=>{const ok=d.done===d.list.length;return(
            <div key={d.date} className="cell"><div className="cell-body" style={{padding:"10px 16px 10px 0"}}>
              <div className="cell-main">
                <div className="cell-title">{dLabel(d.date)}</div>
                <div className="day-frogs" aria-hidden="true">{d.list.map(t=><Frog key={t.id} eaten={t.done} size={18}/>)}</div>
              </div>
              <span className={"cell-value num"+(ok?" met":"")} aria-label={`개구리 ${d.list.length}개 중 ${d.done}개`}>{d.done}/{d.list.length}</span>
            </div></div>);})}
        </div>
      </section>}

    {!noHistory&&<section className="group">
      <div className="group-head small"><h2>최근 4주</h2></div>
      <div className="cells">
        {weeks.map(w=>{const wk=weekOfMonth(w.a),c=w.st.core,ok=c.total>0&&c.done===c.total;return(
          <div key={w.a} className="cell"><div className="cell-body">
            <div className="cell-main">
              <div className="cell-title">{w.cur?"이번 주":`${wk.m}월 ${wk.w}주차`}</div>
              {!c.total&&<div className="cell-sub">핵심 과업 없음</div>}
            </div>
            {c.total>0&&<span className={"cell-value num frog-count"+(ok?" met":"")} aria-label={`개구리 ${c.total}개 중 ${c.done}개`}><Frog eaten={ok} size={16}/>{c.done}/{c.total}</span>}
          </div></div>);})}
      </div>
    </section>}
  </>);
}

/* ── 회고 탭 — 주간 회고 목록(최근 주가 위). 지금 쓸 주를 아직 안 썼으면 맨 위에 '쓰기' 줄.
   줄 = 주차 + 보조 한 줄('다음 주에 해볼 것' 첫 줄, 없으면 기간) + 오른쪽 평균 별점. 누르면 그 주 회고 시트 ── */
function RetroList({weekly,loading,cur,curLabel,drafting,onOpen}){
  if(loading) return <div style={{marginTop:12}}><SkeletonList rows={4}/></div>;
  const weeks=Object.values(weekly).filter(r=>r?.week).sort((a,b)=>a.week<b.week?1:a.week>b.week?-1:0);
  const range=(mon)=>{const d0=fromISO(mon),d6=addDays(d0,6);return `${d0.getMonth()+1}월 ${d0.getDate()}일 ~ ${d6.getMonth()!==d0.getMonth()?`${d6.getMonth()+1}월 `:""}${d6.getDate()}일`;};
  const label=(mon)=>{const w=weekOfMonth(mon);return `${w.m}월 ${w.w}주차`;};
  const avg=(r)=>{const v=WEEKLY_ITEMS.map(k=>r.scores?.[k]).filter(Boolean);return v.length?v.reduce((a,b)=>a+b,0)/v.length:null;};
  const firstLine=(t)=>stripBold(String(t||"").split(/\n/).map(l=>l.replace(/^\s*(?:[-•*·]|\d+[.)])\s*/,"").trim()).find(Boolean)||"");
  return(<>
    {!weekly[cur]&&
      <div className="cells" style={{marginTop:12}}>
        <button className="btn cell tap" onClick={()=>onOpen(cur)}>
          <span className="lead-ico" style={{background:"var(--purple)"}}><Icon name="pencil" size={16}/></span>
          <div className="cell-body">
            <span className="cell-title">{curLabel} 회고 쓰기</span>
            <span style={{display:"flex",alignItems:"center",gap:8}}>
              {drafting&&<span className="cell-value" style={{fontSize:15}}>작성 중</span>}
              <span className="disclosure"><Chevron size={14}/></span>
            </span>
          </div>
        </button>
      </div>}
    {weeks.length
      ? <section className="group">
          <div className="group-head small"><h2>주간 회고</h2></div>
          <div className="cells">
            {weeks.map(r=>{const a=avg(r),sub=firstLine(r.next)||range(r.week);return(
              <button key={r.week} className="btn cell tap" onClick={()=>onOpen(r.week)}>
                <div className="cell-body">
                  <div className="cell-main">
                    <div className="cell-title">{label(r.week)}</div>
                    <div className="cell-sub" style={{whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{sub}</div>
                  </div>
                  <span style={{display:"flex",alignItems:"center",gap:8,flex:"0 0 auto"}}>
                    {a!=null&&<span className="cell-value num retro-avg" aria-label={`평균 ${a.toFixed(1)}점`}><StarSvg size={13}/>{a.toFixed(1)}</span>}
                    <span className="disclosure"><Chevron size={14}/></span>
                  </span>
                </div>
              </button>);})}
          </div>
        </section>
      : weekly[cur]?null:<p className="group-foot" style={{marginTop:20}}>아직 주간 회고가 없어요</p>}
  </>);
}

/* ── 주간 회고 쓰기 — 항목(성과·시간 관리·업무량·멘탈·체력)마다 별점 + 메모, 그 외, 다음 주에 해볼 것.
   맨 위 참고 타일을 누르면 쓰던 화면을 떠나지 않고 그 주 기록을 모달로 봄 ── */
const WEEKLY_FROG="주간 회고 쓰기";   // 일요일 자동 개구리 이름
const REF_TABS=[["frog","개구리"],["done","한 일"],["routine","루틴"],["rating","평점"],["lesson","레슨런"]];
const emptyWeekly=()=>({scores:Object.fromEntries(WEEKLY_ITEMS.map(k=>[k,null])),notes:Object.fromEntries(WEEKLY_ITEMS.map(k=>[k,""])),other:"",next:""});
function WeeklyRetro({mon,saved,loading,draft,setDraft,refData,mode,today,allTasks,onClose,onSave,backLabel="회고"}){
  const [ref,setRef]=useState(null);
  const [busy,setBusy]=useState(false);
  /* 뒤에 깔린 화면까지 닫히지 않도록 먼저 받아서 멈춤 — 참고 모달이 열려 있으면 모달이 먼저 받음 */
  useEffect(()=>{const esc=(e)=>{if(e.key==="Escape"&&!ref){e.stopPropagation();onClose();}};document.addEventListener("keydown",esc,true);return()=>document.removeEventListener("keydown",esc,true);},[onClose,ref]);
  const base=emptyWeekly();
  const src=draft||saved||base;
  const form={scores:{...base.scores,...(src.scores||{})},notes:{...base.notes,...(src.notes||{})},other:src.other||"",next:src.next||""};
  const put=(v)=>setDraft({...form,...v});
  const filled=WEEKLY_ITEMS.some(k=>form.scores[k]||form.notes[k].trim())||form.other.trim()||form.next.trim();
  const save=async()=>{if(!filled||busy)return;setBusy(true);
    try{await onSave({scores:form.scores,notes:Object.fromEntries(WEEKLY_ITEMS.map(k=>[k,form.notes[k].trim()])),other:form.other.trim(),next:form.next.trim()});}
    catch(e){}finally{setBusy(false);}};
  const d0=fromISO(mon), d6=addDays(d0,6);
  const range=`${d0.getMonth()+1}월 ${d0.getDate()}일 ~ ${d6.getMonth()!==d0.getMonth()?`${d6.getMonth()+1}월 `:""}${d6.getDate()}일`;
  const R=refData;
  const tiles=[
    ["frog","개구리","frog","var(--green)",R.core.total?`${R.core.done}/${R.core.total}`:"없음"],
    ["done","한 일","done","var(--green)",`${R.done.length}`],
    ["routine","루틴","check","var(--blue)",`${R.checks}회`],
    ["rating","평점","star","var(--orange)",R.ratingAvg==null?"없음":R.ratingAvg.toFixed(1)],
    ["lesson","레슨런","bulb","var(--purple)",`${R.lessons.length}`],
  ];
  const card=(k,label,withStars)=>(
    <section key={k} className="lcard" aria-label={label}>
      <div className="lfield">
        <div className="lfield-head">
          <span className="lfield-label">{label}</span>
          {withStars&&<span role="radiogroup" aria-label={`${label} 점수`} className="wr-stars">
            {[1,2,3,4,5].map(n=>(
              <button key={n} role="radio" aria-checked={form.scores[k]===n} aria-label={`${n}점`} className={"btn star"+(n<=(form.scores[k]||0)?" on":"")}
                onClick={()=>put({scores:{...form.scores,[k]:form.scores[k]===n?null:n}})}><StarSvg size={22}/></button>))}
          </span>}
        </div>
        <RichField multiline value={withStars?form.notes[k]:form[k]} label={label}
          onChange={v=>withStars?put({notes:{...form.notes,[k]:v.slice(0,1000)}}):put({[k]:v.slice(0,1000)})}/>
      </div>
    </section>);
  return(
    <div role="dialog" aria-modal="true" aria-label={`${R.label} 회고`} className="sheet push" style={{zIndex:85,overflowY:ref?"hidden":undefined}}>
      <header className="navbar scrolled">
        <div className="navbar-in">
          <button className="btn glass-ico" onClick={onClose} aria-label={`${backLabel}로 돌아가기`}><Chevron dir="l" size={20}/></button>
          <span className="nav-title">{R.label} 회고</span>
          <button className="btn txt strong" style={{justifySelf:"end"}} disabled={!filled||busy||loading} onClick={save}>{busy?"저장 중":"저장"}</button>
        </div>
      </header>
      <div className="wrap" style={{paddingTop:4}}>
        <p className="subtitle" style={{margin:"0 4px 4px"}}>{range}</p>
        {/* 참고 — 이번 주 기록. 누르면 모달로 (쓰던 내용은 그대로) */}
        <div className="ref-row" role="group" aria-label="이번 주 기록 참고">
          {tiles.map(([id,name,ic,color,val])=>(
            <button key={id} className="btn ref-tile" onClick={()=>setRef(id)} aria-label={`${name} ${val} 참고하기`}>
              <span className="ref-k">{name}</span>
              <span className="ref-v num"><span style={{color,display:"flex"}}><Icon name={ic} size={14}/></span>{val}</span>
            </button>))}
        </div>
        {loading
          ? <div aria-busy="true">{WEEKLY_ITEMS.map(k=><div key={k} className="lcard" style={{padding:"14px 18px"}}><div className="sk" style={{height:13,width:60}}/><div className="sk" style={{height:16,width:"70%",marginTop:12}}/></div>)}</div>
          : <>
              {WEEKLY_ITEMS.map(k=>card(k,k,true))}
              {card("other","그 외",false)}
              {card("next","다음 주에 해볼 것",false)}
            </>}
      </div>
      {ref&&<RefSheet tab={ref} setTab={setRef} onClose={()=>setRef(null)} R={R} mode={mode} today={today} allTasks={allTasks}/>}
    </div>
  );
}

/* 지난주의 내가 보낸 메시지 — 지난주 회고의 '다음 주에 해볼 것'을 편지처럼. 바깥·✕·Esc로 닫음 */
function MessageSheet({from,text,onClose}){
  useEffect(()=>{const esc=(e)=>{if(e.key==="Escape"){e.stopPropagation();onClose();}};document.addEventListener("keydown",esc,true);return()=>document.removeEventListener("keydown",esc,true);},[onClose]);
  return(
    <div className="ref-back" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="지난주의 내가 보낸 메시지" className="ref-sheet msg-sheet" onClick={e=>e.stopPropagation()}>
        <div className="msg-head">
          <span className="msg-k"><Icon name="mail" size={16}/>{from}의 내가</span>
          <button className="btn ref-x" onClick={onClose} aria-label="닫기">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg></button>
        </div>
        <h2 className="msg-title">이번 주엔 이렇게 해 보자</h2>
        <div className="msg-body"><Lines text={text}/></div>
      </div>
    </div>
  );
}

/* 참고 모달 — 회고 쓰기 위에 바텀 시트로. 맨 위 세그먼트로 다른 기록으로 넘김. 바깥·✕·Esc·아래로 끌기로 닫음 */
function RefSheet({tab,setTab,onClose,R,mode,today,allTasks}){
  const panel=useRef(null), drag=useRef(null);
  useEffect(()=>{const esc=(e)=>{if(e.key==="Escape"){e.stopPropagation();onClose();}};document.addEventListener("keydown",esc,true);return()=>document.removeEventListener("keydown",esc,true);},[onClose]);
  const onStart=(e)=>{drag.current={y:e.touches[0].clientY,dy:0};};
  const onMove=(e)=>{if(!drag.current)return;const dy=Math.max(0,e.touches[0].clientY-drag.current.y);drag.current.dy=dy;if(panel.current)panel.current.style.transform=`translateY(${dy}px)`;};
  const onEnd=()=>{const dy=drag.current?.dy||0;drag.current=null;if(dy>90)onClose();else if(panel.current)panel.current.style.transform="";};
  const title=REF_TABS.find(t=>t[0]===tab)?.[1]||"";
  const dLabel=(iso)=>{const x=fromISO(iso);return iso===today?"오늘":`${x.getMonth()+1}월 ${x.getDate()}일 ${wdOf(iso)}요일`;};
  let body=null;
  if(tab==="frog") body=<TaskDashboard tasks={allTasks} big={R.big} today={today} curMon={fromISO(R.mon)} noHistory/>;
  if(tab==="done") body=<WorkLog items={R.done} mode={mode} today={today} label={R.label}/>;
  if(tab==="routine") body=R.routines.length
    ? <section className="group" style={{marginTop:12}}><div className="cells">
        {R.routines.map(r=>(
          <div key={r.id} className="cell"><div className="cell-body">
            <div className="cell-main"><div className="cell-title">{r.name}</div><div className="cell-sub">지난주 {r.pc}회</div></div>
            <span className={"cell-value num"+(r.c>=r.t?" met":"")}>{Math.min(r.c,r.t)}/{r.t}</span>
          </div></div>))}
      </div></section>
    : <p className="group-foot" style={{marginTop:20}}>루틴이 없어요</p>;
  if(tab==="rating") body=<>
      <div className="card" style={{marginTop:12}}>
        <div className="card-head" style={{color:"var(--orange)"}}><Icon name="star" size={16}/>평균</div>
        <div className="value"><span className="num">{R.ratingAvg==null?"없어요":R.ratingAvg.toFixed(1)}</span>{R.ratingAvg!=null&&<small>점</small>}</div>
      </div>
      <section className="group"><div className="cells">
        {R.ratingDays.filter(x=>x.d<=today).reverse().map(x=>(
          <div key={x.d} className="cell"><div className="cell-body">
            <span className="cell-title">{dLabel(x.d)}</span>
            {x.v?<Stars n={x.v} size={13}/>:<span className="cell-value">—</span>}
          </div></div>))}
      </div></section></>;
  if(tab==="lesson") body=<LessonsList lessons={R.lessons} today={today} readOnly/>;
  return(
    <div className="ref-back" onClick={onClose}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={`${title} 참고`} className="ref-sheet" onClick={e=>e.stopPropagation()}>
        <div className="ref-head" onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd}>
          <span className="ref-grip" aria-hidden="true"/>
          <div className="ref-head-row">
            <div className="seg" role="tablist" aria-label="참고할 기록">
              {REF_TABS.map(([id,name])=>(
                <button key={id} role="tab" aria-selected={tab===id} className={"btn seg-b"+(tab===id?" on":"")} onClick={()=>setTab(id)}>{name}</button>))}
            </div>
            <button className="btn ref-x" onClick={onClose} aria-label="닫기">
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg></button>
          </div>
        </div>
        <div className="ref-body">{body}</div>
      </div>
    </div>
  );
}

/* ── 이번 주 한 일 — 끝낸 과업을 프로젝트·과제별로 묶어 보여 줌 (주간 회고 때 무엇을 어떻게 진행했는지)
   묶기는 /api/worklog(Claude, 없으면 규칙). 같은 목록이면 기기에 저장해 둔 묶음을 바로 씀 ── */
function WorkLog({items,loading,mode,today,label}){
  const key=items.map(t=>`${t.id}:${t.title}`).sort().join("|");
  const [groups,setGroups]=useState(null);
  useEffect(()=>{
    if(loading) return;
    let alive=true;
    if(!items.length){setGroups([]);return;}
    try{const c=JSON.parse(LS.get("wr_worklog")||"{}");if(c.key===key&&c.source==="ai"){setGroups(c.groups);return;}}catch{}
    setGroups(null);
    const list=items.map(t=>({id:t.id,title:t.title,date:t.date}));
    /* Claude가 묶은 결과만 기기에 저장 — 규칙 결과는 다음에 다시 물어봄(키가 생기면 바로 Claude로) */
    const done=(g,source)=>{if(!alive)return;setGroups(g);if(source==="ai")LS.set("wr_worklog",JSON.stringify({key,groups:g,source}));};
    if(mode==="notion") api("/api/worklog",{method:"POST",body:JSON.stringify({week:label,tasks:list})})
      .then(r=>done(r.groups||[],r.source),()=>done(groupTasksByRules(list)));
    else done(groupTasksByRules(list));
    return()=>{alive=false;};
  },[key,loading]);
  if(loading||groups==null) return <div style={{marginTop:12}}><SkeletonList rows={3}/><SkeletonList rows={2}/></div>;
  if(!items.length) return <section className="group" style={{marginTop:12}}><div className="cells"><div className="cell"><div className="cell-body">
    <span className="cell-sub" style={{margin:0}}>아직 끝낸 일이 없어요</span></div></div></div></section>;
  const byId=new Map(items.map(t=>[t.id,t]));
  /* 묶음 밖으로 빠진 과업(묶은 뒤에 새로 끝낸 것 등)은 '그 밖의 일'로 */
  const used=new Set();
  const gs=groups.map(g=>({title:g.title,items:g.ids.map(id=>byId.get(id)).filter(t=>t&&!used.has(t.id)&&used.add(t.id))})).filter(g=>g.items.length);
  const rest=items.filter(t=>!used.has(t.id));
  if(rest.length){const o=gs.find(g=>g.title===OTHER_WORK);if(o)o.items.push(...rest);else gs.push({title:OTHER_WORK,items:rest});}
  const tail=(g)=>g.title===OTHER_WORK?2:g.title==="개인"?1:0;
  gs.sort((a,b)=>tail(a)-tail(b)||b.items.length-a.items.length);
  const dLabel=(iso)=>{const x=fromISO(iso);return iso===today?"오늘":`${x.getMonth()+1}월 ${x.getDate()}일 ${wdOf(iso)}요일`;};
  return(<>
    {gs.map((g,gi)=>(
      <section key={g.title+gi} className="group" style={gi===0?{marginTop:12}:undefined}>
        <div className="group-head small"><h2>{g.title}</h2><span className="group-side num">{g.items.length}개</span></div>
        <div className="cells">
          {[...g.items].sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0).map(t=>(
            <div key={t.id} className="cell">
              {t.big&&<span style={{flex:"0 0 auto"}} aria-label="이번 주 목표"><Frog eaten size={20}/></span>}
              <div className="cell-body"><div className="cell-main">
                <div className="cell-title">{t.title}</div>
                <div className="cell-sub">{t.big?"이번 주 목표":dLabel(t.date)}</div>
              </div></div>
            </div>))}
        </div>
      </section>))}
  </>);
}

/* ── 회고 개구리 카드 — 왼쪽: 큰 개구리·작은 개구리 숫자 나란히 / 오른쪽: 연못처럼 큰 개구리 줄 위, 먹은 작은 개구리 아래 ── */
function FrogCard({big,core,loading,onOpen}){
  const bigDone=big.filter(t=>t.done).length, small=Math.min(core.done,12);
  const stat=(label,d,t)=>(
    <div className="frog-stat"><span className="frog-stat-k">{label}</span>
      {t?<span className="sum-value"><span className="num">{d}/{t}</span><small>개</small></span>:<span className="frog-stat-none">없어요</span>}</div>);
  return(
    <button className="btn sum-card" onClick={onOpen} aria-label="개구리 자세히 보기" aria-busy={loading||undefined}>
      <div className="sum-head">
        <span className="sum-title" style={{color:"var(--green)"}}><Icon name="frog" size={19}/>개구리</span>
        <span className="sum-meta">이번 주<Chevron size={15}/></span>
      </div>
      {loading
        ? <div className="sum-body"><div style={{display:"flex",gap:24}}><div className="sk" style={{height:44,width:80}}/><div className="sk" style={{height:44,width:80}}/></div></div>
        : <div className="sum-body">
            <div className="frog-stats">{stat("큰 개구리",bigDone,big.length)}{stat("작은 개구리",core.done,core.total)}</div>
            {(big.length>0||small>0)&&
              <span className="frog-pond" role="img" aria-label={`큰 개구리 ${big.length}개 중 ${bigDone}개, 작은 개구리 ${core.done}개 먹음`}>
                {big.length>0&&<span className="pond-big">{big.map((t,i)=><span key={t.id} className="frog-pop" style={{animationDelay:`${i*90}ms`}}><Frog eaten={t.done} size={28}/></span>)}</span>}
                {small>0&&<span className="pond-small">{Array.from({length:small},(_,i)=><span key={i} className="frog-pop" style={{animationDelay:`${big.length*90+i*45}ms`}}><Frog eaten size={13}/></span>)}</span>}
              </span>}
          </div>}
    </button>
  );
}

/* 하루 평점 목록 — 최근 평가한 날 */
function RatingHistory({ratings,today}){
  const days=Object.keys(ratings).filter(d=>d<=today&&ratings[d]).sort().reverse().slice(0,20);
  if(!days.length) return <p className="group-foot" style={{marginTop:20}}>아직 평가한 날이 없어요. 오늘 탭의 하루 평가하기에서 남길 수 있어요.</p>;
  return(
    <section className="group">
      <div className="group-head small"><h2>지난 평가</h2></div>
      <div className="cells">
        {days.map(d=>{const x=fromISO(d);return(
          <div key={d} className="cell"><div className="cell-body">
            <span className="cell-title">{x.getMonth()+1}월 {x.getDate()}일 <span style={{color:"var(--label2)"}}>{wdOf(d)}요일</span></span>
            <Stars n={ratings[d]} size={15}/>
          </div></div>);})}
      </div>
    </section>
  );
}

/* ── 아이콘 — SF Symbols 느낌의 단순한 선 아이콘 ── */
function Icon({name,size=22}){
  const p={width:size,height:size,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:1.8,strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":true};
  if(name==="check") return <svg {...p}><circle cx="5" cy="6.5" r="1.6" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="5" cy="17.5" r="1.6" fill="currentColor" stroke="none"/><path d="M9.5 6.5H20M9.5 12H20M9.5 17.5H20"/></svg>;
  if(name==="bulb") return <svg {...p}><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/></svg>;
  if(name==="chart") return <svg {...p}><path d="M5 20V12M10 20V5M15 20v-9M20 20V8"/></svg>;
  if(name==="flame") return <svg {...p}><path d="M12 21c3.9 0 6.5-2.7 6.5-6.4 0-3.3-2.3-5.6-3.8-7.6-.4 1.9-1.5 3-2.7 3.5.2-2.8-1-5.4-3.4-7.5-.3 3.5-4.1 6.2-4.1 11.6C4.5 18.3 7.6 21 12 21z"/></svg>;
  if(name==="done") return <svg {...p}><circle cx="12" cy="12" r="8.5"/><path d="M8.2 12.3 10.8 15l5-5.6"/></svg>;
  if(name==="mail") return <svg {...p}><rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4.5 7 7.5 6 7.5-6"/></svg>;
  if(name==="pencil") return <svg {...p}><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>;
  if(name==="flag") return <svg {...p}><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>;
  if(name==="frog") return <svg {...p}><path d="M7.6 4.6a2.9 2.9 0 0 1 2.7 1.9h3.4a2.9 2.9 0 1 1 4.6 3.1c1.6 1.2 2.6 2.9 2.6 4.8 0 3.4-3.7 5.4-8.9 5.4s-8.9-2-8.9-5.4c0-1.9 1-3.6 2.6-4.8a2.9 2.9 0 0 1 1.9-5z"/><path d="M9 15c1.8 1 4.2 1 6 0"/></svg>;
  if(name==="star") return <svg {...p} fill="currentColor" stroke="none"><path d={STAR}/></svg>;
  return null;
}
function Chevron({dir="r",size=20}){
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={dir==="l"?"M15 5l-7 7 7 7":"M9 5l7 7-7 7"}/></svg>;
}
/* 체크박스 — 둥근 네모, 체크하면 파랑 채움 + 흰 체크 */
function CheckBox({on}){
  return <span className={"cbox"+(on?" on":"")} aria-hidden="true">
    {on&&<svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 7.3 5.8 10 11 4.2" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
  </span>;
}

/* ── 로딩: 실제 화면과 같은 자리의 뼈대 ── */
function LoadingView(){
  return(
    <div className="fade" role="status" aria-label="불러오는 중">
      <div className="sk" style={{height:22,width:90,margin:"26px 16px 10px"}}/>
      <div className="sk" style={{height:180,borderRadius:10}}/>
      <div className="sk" style={{height:22,width:110,margin:"30px 16px 10px"}}/>
      <div className="sk" style={{height:240,borderRadius:10}}/>
    </div>
  );
}

/* ── 루틴 체크 요약 (건강 앱 요약 카드처럼) ──
   이번 주 누적 체크와 지난주 같은 요일까지의 누적 비교 (지난주 점선 / 이번 주 실선) */
function PaceCard({p}){
  const [hi,setHi]=useState(null);
  if(!p) return null;
  const {todayIdx,cur,prev,now}=p;
  const W=560,H=96,PX=10,PT=10,PB=6;
  const last=DAYS.length-1;
  const max=Math.max(prev[last],now,1);
  const X=(i)=>PX+(W-PX*2)*i/last, Y=(v)=>PT+(H-PT-PB)*(1-v/max);
  const pts=(arr,n)=>arr.slice(0,n).map((v,i)=>`${X(i)},${Y(v)}`).join(" ");
  const pick=(e)=>{const r=e.currentTarget.getBoundingClientRect();const x=(e.clientX-r.left)/r.width*W;
    setHi(Math.max(0,Math.min(last,Math.round((x-PX)/((W-PX*2)/last)))));};
  return(<>
    <div className="card" style={{marginTop:8}}>
      <div className="card-head" style={{color:"var(--blue)"}}><Icon name="check" size={17}/>이번 주 체크</div>
      <div className="value"><span className="num">{now}</span><small>회</small></div>
      <div style={{position:"relative",marginTop:14}} onPointerMove={pick} onPointerDown={pick}
        onPointerLeave={e=>{if(e.pointerType==="mouse")setHi(null);}}>
        {hi!=null&&
          <div className="tip" style={{left:`${X(hi)/W*100}%`,transform:`translate(${hi<=0?"-8%":hi>=last?"-92%":"-50%"},-100%)`}}>
            <div style={{fontWeight:600}}>{DAYS[hi]}요일까지</div>
            <div>이번 주 <b className="num">{hi<=todayIdx?`${cur[hi]}회`:"–"}</b></div>
            <div style={{color:"var(--label2)"}}>지난주 <span className="num">{prev[hi]}회</span></div>
          </div>}
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{display:"block",overflow:"visible",touchAction:"pan-y"}} aria-hidden="true">
          {[0,.5,1].map(f=><line key={f} x1={PX} x2={W-PX} y1={Y(max*f)} y2={Y(max*f)} stroke="var(--sep)" strokeWidth="1"/>)}
          {hi!=null&&<line x1={X(hi)} x2={X(hi)} y1={PT-6} y2={H-PB+2} stroke="var(--label3)" strokeWidth="1"/>}
          <polyline points={pts(prev,DAYS.length)} fill="none" stroke="var(--gray2)" strokeWidth="2" strokeDasharray="4 5" strokeLinecap="round" strokeLinejoin="round"/>
          <polyline points={pts(cur,todayIdx+1)} fill="none" stroke="var(--blue)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
          {hi!=null&&<circle cx={X(hi)} cy={Y(prev[hi])} r="4" fill="var(--gray2)"/>}
          {hi!=null&&hi<todayIdx&&<circle cx={X(hi)} cy={Y(cur[hi])} r="4" fill="var(--blue)"/>}
          <circle cx={X(todayIdx)} cy={Y(now)} r="5.5" fill="var(--blue)" stroke="var(--cell)" strokeWidth="2.5"/>
        </svg>
      </div>
      <div className="axis" style={{padding:`6px ${PX/W*100}% 0`}}>
        {DAYS.map((d,i)=><span key={d} className={i===todayIdx?"on":undefined} style={{opacity:i>todayIdx?.45:1}}>{d}</span>)}
      </div>
    </div>
  </>);
}

/* ── 잔디 ── 세로 5칸(월~금) × N주 */
const GRASS_BG={full:"var(--blue)",part:"rgba(var(--blue-rgb),.32)",empty:"var(--fill)",pre:"var(--fill2)",off:"var(--fill2)",future:"transparent"};
function Grass({cell,endISO,weeks,today,gap=3,radius=3}){
  const endMon=mondayOf(fromISO(endISO));
  const cols=Array.from({length:weeks},(_,i)=>addDays(endMon,-(weeks-1-i)*7));
  /* 월 라벨은 주말 포함 7일 안에 1일이 있는지로 판단 (1일이 주말이어도 표시) */
  const firstOf=cols.map(m=>Array.from({length:7},(_,i)=>toISO(addDays(m,i))).find(x=>x.endsWith("-01")));
  /* 그 주에 1일이 있으면 월 표시. 첫 칸은 바로 옆 칸에 월 표시가 없을 때만 (글자 겹침 방지) */
  const monthAt=cols.map((m,i)=>firstOf[i]?fromISO(firstOf[i]).getMonth()+1:i===0&&!firstOf[1]?m.getMonth()+1:null);
  const lab={fontSize:11,color:"var(--label2)",lineHeight:1,whiteSpace:"nowrap"};
  const kids=[<span key="dm"/>];
  DAYS.forEach((d,i)=>kids.push(<span key={"d"+i} style={{...lab,display:"flex",alignItems:"center",paddingRight:4,visibility:i%2===0?"visible":"hidden"}}>{d}</span>));
  cols.forEach((m,ci)=>{
    kids.push(<span key={"m"+ci} style={{...lab,width:0,overflow:"visible",alignSelf:"end"}}>{monthAt[ci]?`${monthAt[ci]}월`:""}</span>);
    weekDatesFrom(m).forEach(iso=>{
      const st=cell(iso);
      kids.push(<span key={iso} title={iso} style={{aspectRatio:"1",borderRadius:radius,background:GRASS_BG[st],
        boxShadow:iso===today?"0 0 0 1.5px var(--label)":"none"}}/>);
    });
  });
  return(
    <div style={{display:"grid",gridTemplateColumns:`auto repeat(${weeks},minmax(0,1fr))`,
      gridTemplateRows:`16px repeat(${DAYS.length},auto)`,gridAutoFlow:"column",columnGap:gap,rowGap:gap,minWidth:0}}>
      {kids}
    </div>
  );
}

/* 회고 목록의 한 행 — 이름 + 연속 기록 | 최근 3주 잔디 · 누르면 상세 */
function ItemRow({st,today,onOpen}){
  const mon0=addDays(mondayOf(fromISO(today)),-14);
  const weeks=[0,1,2].map(i=>weekDatesFrom(addDays(mon0,i*7)));
  return(
    <button className="btn cell tap" onClick={onOpen} aria-label={`${st.h.name} 자세히 보기`}>
      <div className="cell-body">
        <div className="cell-main">
          <div className="cell-title" style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{st.h.name}</div>
          <div className="cell-sub">
            이번 주 {Math.min(st.wc,st.t)}/{st.t}
            {st.cur>0&&<span className="streak"><Icon name="flame" size={13}/>{st.cur}{st.unit} 연속</span>}
          </div>
        </div>
        <div aria-hidden="true" style={{display:"grid",gridTemplateColumns:`repeat(${DAYS.length},10px)`,gap:3,flex:"0 0 auto"}}>
          {weeks.flat().map(iso=>{const k=st.cell(iso);return <span key={iso} style={{width:10,height:10,borderRadius:2.5,
            background:GRASS_BG[k],boxShadow:iso===today?"0 0 0 1.5px var(--label)":"none"}}/>;})}
        </div>
        <span className="disclosure"><Chevron size={14}/></span>
      </div>
    </button>
  );
}

/* ── 루틴 상세 ── 잔디 · 통계 · 월별 기록 (iOS 푸시 화면처럼) */
const PAGE_WEEKS=22;
function ItemDetail({st,today,isNotion,onClose,backLabel="통계"}){
  const [page,setPage]=useState(0);
  const maxPage=Math.floor(52/PAGE_WEEKS);
  const endISO=toISO(addDays(mondayOf(fromISO(today)),-7*PAGE_WEEKS*page+6));
  const startISO=toISO(addDays(fromISO(endISO),-(7*PAGE_WEEKS-1)));
  const md=(iso)=>{const d=fromISO(iso);return `${d.getFullYear()!==fromISO(today).getFullYear()?`${d.getFullYear()}년 `:""}${d.getMonth()+1}월 ${d.getDate()}일`;};
  useEffect(()=>{const esc=(e)=>{if(e.key==="Escape")onClose();};document.addEventListener("keydown",esc);return()=>document.removeEventListener("keydown",esc);},[onClose]);

  const byMonth=[]; for(const iso of st.records){const k=iso.slice(0,7);let g=byMonth[byMonth.length-1];if(!g||g.k!==k){g={k,items:[]};byMonth.push(g);}g.items.push(iso);}
  const row=(label,value,sub)=>(
    <div className="cell"><div className="cell-body">
      <div className="cell-main"><div className="cell-title">{label}</div>{sub&&<div className="cell-sub">{sub}</div>}</div>
      <span className="cell-value num">{value}</span>
    </div></div>
  );
  return(
    <div role="dialog" aria-modal="true" aria-label={`${st.h.name} 기록`} className="sheet">
      <header className="navbar scrolled" style={{position:"sticky"}}>
        <div className="navbar-in">
          <button className="btn glass-ico" onClick={onClose} aria-label={`${backLabel}(으)로 돌아가기`}><Chevron dir="l" size={20}/></button>
          <span className="nav-title">{st.h.name}</span>
          {isNotion
            ? <a className="btn txt" style={{justifySelf:"end"}} href={`https://www.notion.so/${String(st.h.id).replace(/-/g,"")}`} target="_blank" rel="noopener noreferrer" aria-label="노션에서 편집">편집</a>
            : <span/>}
        </div>
      </header>
      <div className="wrap" style={{paddingTop:8}}>
        <div className="card">
          <div className="card-head" style={{color:"var(--blue)"}}><Icon name="check" size={17}/>{freqLabel(st.h)}</div>
          <div style={{marginTop:12}}><Grass cell={st.cell} endISO={endISO} weeks={PAGE_WEEKS} today={today}/></div>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginTop:12}}>
            <button className="btn nav-ico" onClick={()=>setPage(p=>Math.min(maxPage,p+1))} disabled={page>=maxPage} aria-label="이전 기간"><Chevron dir="l"/></button>
            <span style={{fontSize:13,color:"var(--label2)"}}>{md(startISO)} – {md(endISO>today?today:endISO)}</span>
            <button className="btn nav-ico" onClick={()=>setPage(p=>Math.max(0,p-1))} disabled={page===0} aria-label="다음 기간"><Chevron dir="r"/></button>
          </div>
        </div>

        <section className="group" style={{marginTop:20}}>
          <div className="cells">
            {row("연속 기록",`${st.cur}${st.unit}`,`가장 길었던 건 ${st.best}${st.unit}`)}
            {row("전체 체크",`${st.total}회`,`${md(st.startISO)}부터`)}
            {row("이번 주",`${Math.min(st.wc,st.t)}/${st.t}`,st.wc>=st.t?"목표를 채웠어요":`${st.t-st.wc}회 남았어요`)}
            {row("목표를 채운 주",st.elig?`${st.ok}주`:"–",st.elig?`최근 ${st.elig}주 가운데`:"아직 지난 기록이 없어요")}
          </div>
        </section>

        {byMonth.length===0
          ? <p className="group-foot" style={{marginTop:24}}>아직 체크한 날이 없어요.</p>
          : byMonth.slice(0,6).map(g=>{
              const [y,m]=g.k.split("-");
              return(
                <section key={g.k} className="group">
                  <div className="group-head small"><h2>{y}년 {Number(m)}월</h2><span className="group-side num">{g.items.length}회</span></div>
                  <div className="cells">
                    {g.items.map(iso=>{const d=fromISO(iso);return(
                      <div key={iso} className="cell"><div className="cell-body">
                        <span className="cell-title">{d.getMonth()+1}월 {d.getDate()}일</span>
                        <span className="cell-value">{wdOf(iso)}요일</span>
                      </div></div>);})}
                  </div>
                </section>
              );
            })}
      </div>
    </div>
  );
}

/* 순서가 바뀐 줄을 제자리에서 새 자리로 미끄러지게(FLIP). 줄마다 data-flip="id"
   — 그리기 직후 지난번 위치와의 차이만큼 되돌렸다가 0으로 움직임. 모션 줄이기 설정에선 끔 */
function useFlip(ref){
  const prev=useRef(new Map());
  useLayoutEffect(()=>{
    const box=ref.current; if(!box) return;
    const top0=box.getBoundingClientRect().top, now=new Map();
    box.querySelectorAll(":scope>[data-flip]").forEach(el=>now.set(el.dataset.flip,el.getBoundingClientRect().top-top0));
    const still=window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if(!still) box.querySelectorAll(":scope>[data-flip]").forEach(el=>{
      const was=prev.current.get(el.dataset.flip), dy=was==null?0:was-now.get(el.dataset.flip);
      if(Math.abs(dy)>1) el.animate([{transform:`translateY(${dy}px)`},{transform:"none"}],{duration:320,easing:"cubic-bezier(.2,.8,.2,1)"});
    });
    prev.current=now;
  });
}

/* 할 일 정렬 — 고정 → 안 한 일 → 우선순위(핵심·높음·보통·Backlog·없음), 같은 묶음 안에선 순서(order), 없으면 불러온 순서 */
const P_RANK={핵심:0,높음:1,보통:2,Backlog:3,낮음:3};
const sameGroup=(a,b)=>stageOf(a)===stageOf(b)&&(P_RANK[a.priority]??4)===(P_RANK[b.priority]??4);
/* 정렬 단계 — 고정 → 핵심(오늘의 개구리는 끝내도 위에 남음) → 안 한 일 → 끝낸 일 */
const stageOf=(t)=>t.pinned?(t.done?.5:0):t.priority==="핵심"?1:t.done?3:2;
function sortTasks(list){
  return list.map((t,i)=>({t,i})).sort((a,b)=>stageOf(a.t)-stageOf(b.t)
    ||(P_RANK[a.t.priority]??4)-(P_RANK[b.t.priority]??4)||(a.t.order??1e6+a.i)-(b.t.order??1e6+b.i)).map(({t})=>t);
}

/* ── 이번 주 큰 개구리 — 이번 주 안에 반드시 끝낼 일(최대 3개, 금요일 마감) ──
   개구리를 누르면 먹음(완료), 이름은 그 자리에서 고침, ⋯에 위로·아래로(순서)·삭제. 비어 있으면 지난주 못 끝낸 것을 이어 올 수 있음 */
const BIG_MAX=3;
function BigFrogs({items,loading,carry=[],onAdd,onToggle,onRename,onMove,onDelete,onCarry}){
  const [draft,setDraft]=useState("");
  const [edit,setEdit]=useState(null);
  const [more,setMore]=useState(null);
  const add=()=>{const t=draft.trim();if(!t||items.length>=BIG_MAX)return;onAdd(t);setDraft("");};
  const commit=()=>{if(!edit)return;const t=items.find(x=>x.id===edit.id),v=edit.text.trim();if(t&&v&&v!==t.title)onRename(t,v);setEdit(null);};
  const done=items.filter(t=>t.done).length;
  const listRef=useRef(null); useFlip(listRef);
  return(
    <section className="group">
      <div className="group-head">
        <h2>이번 주 목표</h2>
        <span className="group-side">{items.length>0&&<span className="num">{done}/{items.length}</span>}</span>
      </div>
      <div className="cells" ref={listRef}>
        {loading&&<SkeletonCell check w={58}/>}
        {!loading&&items.map(t=>(
          <div key={t.id} className="cell" data-flip={t.id}>
            <button className="btn big-frog" role="checkbox" aria-checked={t.done} aria-label={`${t.title} ${t.done?"먹음":"아직"}`} onClick={()=>onToggle(t)}>
              <Frog eaten={t.done} size={26}/></button>
            <div className="cell-body">
              {edit?.id===t.id
                ? <input className="cell-input" autoFocus value={edit.text} maxLength={200} aria-label="큰 개구리 이름"
                    onChange={e=>setEdit({id:t.id,text:e.target.value})} onBlur={commit}
                    onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();commit();}if(e.key==="Escape")setEdit(null);}}/>
                : <button className={"btn cell-title edit"+(t.done?" done":"")} onClick={()=>setEdit({id:t.id,text:t.title})}>{t.title}</button>}
              {
                <button className="btn more" aria-label={`${t.title} 더보기`} aria-haspopup="menu"
                  onClick={(e)=>{e.stopPropagation();setMore({t,rect:e.currentTarget.getBoundingClientRect()});}}>
                  <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="1.6"/><circle cx="7.6" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="16.4" cy="12" r="1.3" fill="currentColor"/></svg>
                </button>}
            </div>
          </div>))}
        {!loading&&items.length===0&&carry.length>0&&
          <button className="btn cell tap" onClick={()=>onCarry(carry)}>
            <span className="lead-ico" style={{background:"var(--green)"}}><Icon name="frog" size={16}/></span>
            <div className="cell-body"><div className="cell-main"><div className="cell-title">지난주에서 이어 하기</div>
              <div className="cell-sub">못 끝낸 큰 개구리 {carry.length}개</div></div><span className="disclosure"><Chevron size={14}/></span></div>
          </button>}
        {!loading&&items.length<BIG_MAX&&
          <div className="cell">
            <span className="add-ico" aria-hidden="true"/>
            <div className="cell-body">
              <input className="cell-input" value={draft} maxLength={200} enterKeyHint="done"
                placeholder={items.length?"하나 더 추가":"이번 주 반드시 끝낼 일"} aria-label="새 큰 개구리"
                onChange={e=>setDraft(e.target.value)}
                onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();add();}}}/>
            </div>
          </div>}
      </div>
      {more&&(()=>{const idx=items.findIndex(x=>x.id===more.t.id);return(
      <Popover rect={more.rect} rows={1+(idx>0?1:0)+(idx<items.length-1?1:0)} label="이번 주 목표 더보기" onClose={()=>setMore(null)}>
        {idx>0&&<button role="menuitem" className="btn pop-row" onClick={()=>{const t=more.t;setMore(null);onMove(items,t,-1);}}>위로 올리기</button>}
        {idx<items.length-1&&<button role="menuitem" className="btn pop-row" onClick={()=>{const t=more.t;setMore(null);onMove(items,t,1);}}>아래로 내리기</button>}
        <button role="menuitem" className="btn pop-row danger" onClick={()=>{const t=more.t;setMore(null);onDelete(t);}}>삭제하기</button>
      </Popover>);})()}
    </section>
  );
}

/* ── 오늘 할 일 ── 둥근 체크 = 노션 '완료', 이름을 누르면 바로 고침, 맨 아래에서 새로 추가 (미리 알림 앱처럼) */
/* 노션 선택지 색 이름 → 태그 색 (노션 팔레트와 같은 이름만 받음) */
const NOTION_COLORS=["default","gray","brown","orange","yellow","green","blue","purple","pink","red"];
function TasksSection({title,tasks,err,dbUrl,loading,priorities=[],onAdd,onToggle,onRename,onPriority,onDuplicate,onTomorrow,onDelete,onMoveUndone,onPin,onMove,onOpenWeekly}){
  const sorted=sortTasks(tasks);
  const listRef=useRef(null); useFlip(listRef);
  const groupOf=(t)=>sorted.filter(x=>sameGroup(x,t));
  const [manage,setManage]=useState(null);   // 관리하기 메뉴 위치
  const undone=tasks.filter(t=>!t.done&&t.priority!=="핵심");   // 핵심은 그날의 기록이라 옮기지 않음
  const [draft,setDraft]=useState("");
  /* 새 할 일은 우선순위 '낮음'(없으면 마지막 선택지)으로 저장 — 입력 줄엔 태그를 보이지 않고, 추가된 뒤 태그를 눌러 바꿈 */
  const defPrio=(priorities.find(o=>o.name==="Backlog")||priorities.find(o=>o.name==="낮음")||priorities[priorities.length-1])?.name||"";
  const [pop,setPop]=useState(null);     // { id: 과업 id, rect }
  const [more,setMore]=useState(null);   // ⋯ 메뉴 { t, rect }
  const [edit,setEdit]=useState(null);   // { id, text }
  const add=()=>{const t=draft.trim();if(!t)return;onAdd(t,defPrio);setDraft("");};
  const openPop=(id,e)=>{e.stopPropagation();setPop({id,rect:e.currentTarget.getBoundingClientRect()});};
  const tagOf=(name,color,onClick,label)=>(
    <PrioTag as="button" name={name} color={color} aria-haspopup="menu" aria-label={label} onClick={onClick}/>);
  const commit=()=>{
    if(!edit) return;
    const t=tasks.find(x=>x.id===edit.id), v=edit.text.trim();
    if(t&&v&&v!==t.title) onRename(t,v);
    setEdit(null);
  };
  const done=tasks.filter(t=>t.done).length;
  return(
    <section className="group">
      <div className="group-head">
        <h2>{title}</h2>
        <span className="group-side">
          {tasks.length>0&&<span className="num">{done}/{tasks.length}</span>}
          {/* 우선순위·마감일 바꾸기, 삭제는 노션 과업 목록에서 */}
          <button className="btn txt" aria-haspopup="menu" onClick={(e)=>{e.stopPropagation();setManage(e.currentTarget.getBoundingClientRect());}}>관리하기</button>
        </span>
      </div>
      {err&&<div className="banner" style={{margin:"0 0 8px"}}>{err}</div>}
      <div className="cells" ref={listRef}>
        {loading&&[0,1,2].map(i=><SkeletonCell key={i} check w={[62,48,70][i]}/>)}
        {/* 고정 → 안 한 일 → 우선순위 순, 같은 묶음 안에선 내가 정한 순서(⋯ 위로·아래로) */}
        {!loading&&sorted.map(t=>(
          <div key={t.id} className="cell" data-flip={t.id}>
            <span role="checkbox" aria-checked={t.done} aria-label={t.title} tabIndex={0} className="hit"
              onClick={()=>onToggle(t)}
              onKeyDown={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();onToggle(t);}}}>
              {/* 핵심 과업 = 그날의 개구리 — 체크박스 대신 개구리, 끝내면 초록으로 먹음 */}
              {t.priority==="핵심"?<span className="task-frog"><Frog eaten={t.done} size={24}/></span>:<CheckBox on={t.done}/>}</span>
            <div className="cell-body">
              {edit?.id===t.id
                ? <input className="cell-input" autoFocus value={edit.text} maxLength={200} aria-label="할 일 이름"
                    onChange={e=>setEdit({id:t.id,text:e.target.value})} onBlur={commit}
                    onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();commit();}if(e.key==="Escape")setEdit(null);}}/>
                : <button className={"btn cell-title edit"+(t.done?" done":"")} onClick={()=>setEdit({id:t.id,text:t.title})}>{t.title}</button>}
              {t.pinned&&<svg className="pin-ico" width="12" height="12" viewBox="0 0 24 24" aria-label="고정됨"><path d="M14.5 3 21 9.5l-2.2.7-3.6 3.6.4 4.9-1.5 1.5-4.2-4.2L5 21l-.9-.9 5-4.9-4.2-4.2 1.5-1.5 4.9.4 3.6-3.6z" fill="currentColor"/></svg>}
              {priorities.length>0&&(t.priority
                ? tagOf(t.priority,t.priorityColor,(e)=>openPop(t.id,e),`우선순위 ${t.priority}, 바꾸기`)
                : <button className="btn prio-blank" aria-haspopup="menu" aria-label="우선순위 정하기" onClick={(e)=>openPop(t.id,e)}/>)}
              {
                <button className="btn more" aria-label={`${t.title} 더보기`} aria-haspopup="menu"
                  onClick={(e)=>{e.stopPropagation();setMore({t,rect:e.currentTarget.getBoundingClientRect()});}}>
                  <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="1.6"/><circle cx="7.6" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="16.4" cy="12" r="1.3" fill="currentColor"/></svg>
                </button>}
            </div>
          </div>
        ))}
        <div className="cell">
          <span className="add-ico" aria-hidden="true"/>
          <div className="cell-body">
            <input className="cell-input" value={draft} maxLength={200} placeholder="할 일 추가" enterKeyHint="done"
              aria-label="새 할 일" onChange={e=>setDraft(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();add();}}}/>
          </div>
        </div>
      </div>
      {manage&&<Popover rect={manage} rows={dbUrl?2:1} label="할 일 관리" onClose={()=>setManage(null)}>
        {dbUrl&&<a role="menuitem" className="btn pop-row" href={dbUrl} target="_blank" rel="noopener noreferrer" onClick={()=>setManage(null)}>노션 이동하기</a>}
        <button role="menuitem" className="btn pop-row" disabled={!undone.length} onClick={()=>{setManage(null);onMoveUndone(undone);}}>
          <span>못 한 일 미루기</span><span className="pop-count num">{undone.length||""}</span></button>
      </Popover>}
      {more&&(()=>{const g=groupOf(more.t), gi=g.findIndex(x=>x.id===more.t.id), up=gi>0, down=gi<g.length-1;return(
      <Popover rect={more.rect} rows={4+(up?1:0)+(down?1:0)+(more.t.title===WEEKLY_FROG&&onOpenWeekly?1:0)} label="할 일 더보기" onClose={()=>setMore(null)}>
        {more.t.title===WEEKLY_FROG&&onOpenWeekly&&<button role="menuitem" className="btn pop-row" onClick={()=>{setMore(null);onOpenWeekly();}}>회고 쓰러 가기</button>}
        <button role="menuitem" className="btn pop-row" onClick={()=>{const t=more.t;setMore(null);onPin(t);}}>{more.t.pinned?"고정 해제":"맨 위에 고정"}</button>
        {up&&<button role="menuitem" className="btn pop-row" onClick={()=>{const t=more.t;setMore(null);onMove(g,t,-1);}}>위로 올리기</button>}
        {down&&<button role="menuitem" className="btn pop-row" onClick={()=>{const t=more.t;setMore(null);onMove(g,t,1);}}>아래로 내리기</button>}
        <button role="menuitem" className="btn pop-row" onClick={()=>{const t=more.t;setMore(null);onDuplicate(t);}}>복제하기</button>
        <button role="menuitem" className="btn pop-row" onClick={()=>{const t=more.t;setMore(null);onTomorrow(t);}}>내일 하기</button>
        <button role="menuitem" className="btn pop-row danger" onClick={()=>{const t=more.t;setMore(null);onDelete(t);}}>삭제하기</button>
      </Popover>);})()}
      {pop&&<PrioPopover rect={pop.rect} options={priorities}
        value={tasks.find(t=>t.id===pop.id)?.priority||""}
        onClose={()=>setPop(null)}
        onPick={(name)=>{const id=pop.id;setPop(null);
          const t=tasks.find(x=>x.id===id);if(t&&t.priority!==name)onPriority(t,name);}}/>}
      {!loading&&tasks.length===0&&!err&&<p className="group-foot">이날 마감인 할 일이 없어요. 노션 과업 목록과 함께 맞춰져요.</p>}
    </section>
  );
}

/* ── 우선순위 팝오버 — 태그 아래(화면 아래쪽이면 위)에 뜨는 선택 목록. 고르면 바로 반영 ──
   목록(.cells)이 잘라내지 않도록 화면 기준(fixed)으로 띄움 */
function Popover({rect,rows,label,wide,onClose,children}){
  useEffect(()=>{
    const esc=(e)=>{if(e.key==="Escape"){e.stopPropagation();onClose();}};
    document.addEventListener("keydown",esc,true); window.addEventListener("scroll",onClose,{passive:true});
    return()=>{document.removeEventListener("keydown",esc,true);window.removeEventListener("scroll",onClose);};
  },[onClose]);
  /* 그린 뒤 화면 좌우 끝(12px 안쪽)을 벗어나면 그만큼 안으로 당김 (스크롤바 자리 등으로 계산이 어긋날 때) */
  const el=useRef(null);
  useLayoutEffect(()=>{const d=el.current;if(!d)return;const r=d.getBoundingClientRect(),cur=parseFloat(d.style.right)||0;
    if(r.left<12) d.style.right=`${cur-(12-r.left)}px`; else if(r.right>window.innerWidth-12) d.style.right=`${cur+(r.right-window.innerWidth+12)}px`;});
  /* 아래에 다 들어가면 아래, 아니면 공간이 넓은 쪽. 펼쳐져 길어지면(우선순위 기준 등) 그 안에서 스크롤 */
  const vw=document.documentElement.clientWidth;   // 스크롤바 자리를 뺀 실제 폭 (fixed 기준)
  const H=rows*44+12, W=wide?Math.min(300,vw-24):170;
  const spaceBelow=window.innerHeight-rect.bottom-20, spaceAbove=rect.top-20;
  const below=H<=spaceBelow||spaceBelow>=spaceAbove;
  const style={right:Math.min(Math.max(12,vw-rect.right),vw-12-W),
    ...(below?{top:rect.bottom+8}:{bottom:window.innerHeight-rect.top+8}),
    maxHeight:below?spaceBelow:spaceAbove,...(wide?{width:W}:{})};
  return(<>
    <div className="pop-scrim" onClick={onClose}/>
    <div ref={el} role="menu" aria-label={label} className="pop fade" style={style}>{children}</div>
  </>);
}
/* 우선순위 기준 — "안 하면?"에 처음 '예'가 나오는 단계를 고름 (위에서부터) */
const PRIO_GUIDE=[
  {name:"핵심",line:"오늘 반드시 끝내야 하는 일 (작은 개구리)",ask:"오늘 야근하거나, 오늘 약속·마감이 깨져요"},
  {name:"높음",line:"오늘 못 끝내면 내일이 막히는 일",ask:"내일 일정이 밀리거나, 누군가 기다려요"},
  {name:"보통",line:"오늘 끝내면 좋은 일",ask:"조금 늦어질 뿐 큰 문제는 없어요"},
  {name:"Backlog",line:"언젠가 해야 하는 일",ask:"아무 일도 없어요"},
];
function PrioPopover({rect,options,value,onPick,onClose}){
  const [guide,setGuide]=useState(false);
  const row=(name,color,label)=>(
    <button key={name||"none"} role="menuitemradio" aria-checked={value===name} className="btn pop-row" onClick={()=>onPick(name)}>
      {name?<PrioTag name={name} color={color}/>:<span>{label}</span>}
      <span className="pop-check" aria-hidden="true">{value===name?"✓":""}</span>
    </button>);
  return(
    <Popover rect={rect} rows={options.length+2+(guide?6:0)} wide={guide} label="우선순위" onClose={onClose}>
      {options.map(o=>row(o.name,o.color))}
      {row("",null,"없음")}
      <button className="btn pop-guide-btn" aria-expanded={guide} onClick={(e)=>{const b=e.currentTarget;setGuide(v=>!v);
        requestAnimationFrame(()=>b.parentElement?.scrollTo({top:b.offsetTop-8,behavior:"smooth"}));}}>우선순위 기준<Chevron size={12}/></button>
      {guide&&<div className="pop-guide">
        {PRIO_GUIDE.map(g=>{const o=options.find(x=>x.name===g.name||(g.name==="Backlog"&&x.name==="낮음"));return(
          <div key={g.name} className="pg-row">
            <PrioTag name={o?.name||g.name} color={o?.color}/>
            <div className="pg-line">{g.line}</div>
            <div className="pg-ask">안 하면? {g.ask}</div>
          </div>);})}
        <p className="pg-foot">위에서부터 '안 하면?'에 처음 해당하는 단계를 골라요. 핵심은 하루 1~2개가 좋아요.</p>
      </div>}
    </Popover>);
}

/* ── 하루 평가 ── 접힌 상태: 한 줄 / 펼친 상태: 별 5개 + '레슨런 쓰기' + 제출하기 */
/* 별을 누르면 바로 저장 (같은 별을 다시 누르면 지움) — 제출 버튼 없음 */
function RatingCard({score,open,lessonCount,draft,onToggle,onWrite,onRate}){
  const nD=draft.cards.filter(c=>c.p.trim()||c.t.trim()).length;
  const writeSummary=[lessonCount>0&&`${lessonCount}개 저장됨`,nD>0&&`${nD}개 작성 중`].filter(Boolean).join(" · ");
  return(
    <section className="group" style={{marginTop:0}}>
      <div className="cells">
        <button className="btn cell tap" onClick={onToggle} aria-expanded={open}>
          <span className="lead-ico" style={{background:"var(--orange)"}}><Icon name="star" size={16}/></span>
          <div className="cell-body">
            <span className="cell-title">하루 평가하기</span>
            <span style={{display:"flex",alignItems:"center",gap:8}}>
              {!open&&score>0&&<Stars n={score} size={13}/>}
              {!open&&lessonCount>0&&<span className="cell-value" style={{fontSize:15}}>레슨런 {lessonCount}</span>}
              <span className="disclosure" style={{transform:open?"rotate(90deg)":"none"}}><Chevron size={14}/></span>
            </span>
          </div>
        </button>
        {open&&<>
          <div className="cell" style={{cursor:"default"}}>
            <div className="cell-body" style={{justifyContent:"center",padding:"10px 16px 12px 0"}}>
              <div role="radiogroup" aria-label="하루 평점" style={{display:"flex",gap:6}}>
                {[1,2,3,4,5].map(n=>(
                  <button key={n} role="radio" aria-checked={score===n} aria-label={`${n}점`} className={"btn star"+(n<=score?" on":"")}
                    onClick={()=>onRate(score===n?0:n)}><StarSvg size={36}/></button>
                ))}
              </div>
            </div>
          </div>
          <button className="btn cell tap" onClick={onWrite}>
            <span className="lead-ico" style={{background:"var(--purple)"}}><Icon name="bulb" size={16}/></span>
            <div className="cell-body">
              <div className="cell-main">
                <div className="cell-title">레슨런 쓰기</div>
                {writeSummary&&<div className="cell-sub">{writeSummary}</div>}
              </div>
              <span className="disclosure"><Chevron size={14}/></span>
            </div>
          </button>
        </>}
      </div>
    </section>
  );
}

/* ── 레슨런 작성 화면 ── 카드 한 장 = 상황/문제 + 해볼 것 한 단위.
   상황/문제를 다 쓰고(칸을 벗어나면) 해볼 것이 비어 있으면, 해볼 것 칸 안에 제안을 한 번 띄움.
   제안은 넣기/닫기를 누를 때까지 그대로 둠(입력 중에 생겼다 없어지지 않게). 저장은 이 화면에서 바로 */
let cardSeq=0;
const newCard=()=>({id:`c${Date.now().toString(36)}${cardSeq++}`,p:"",t:""});
function LessonEditor({dateLabel,draft,setDraft,suggest,onClose,onSave,onDelete,single}){
  const [blank]=useState(newCard);
  const cards=draft.cards.length?draft.cards:[blank];
  const [sugs,setSugs]=useState({});   // { cardId: { for: 상황/문제, text } }
  const [closed,setClosed]=useState({}); // { cardId: 닫은 제안 문장 }
  const [busy,setBusy]=useState(false);
  const asked=useRef({});               // { cardId: 마지막으로 제안을 받은 상황/문제 }
  const refs=useRef({});
  const [focusId,setFocusId]=useState(null);
  /* 뒤에 깔린 하위 화면까지 닫히지 않도록 먼저 받아서 멈춤 */
  useEffect(()=>{const esc=(e)=>{if(e.key==="Escape"){e.stopPropagation();onClose();}};document.addEventListener("keydown",esc,true);return()=>document.removeEventListener("keydown",esc,true);},[onClose]);
  useEffect(()=>{if(!focusId)return;const el=refs.current[focusId];if(el){el.focus();el.scrollIntoView?.({block:"center",behavior:"smooth"});}setFocusId(null);},[focusId]);
  const put=(next)=>setDraft({cards:next});
  const patch=(id,v)=>put(cards.map(c=>c.id===id?{...c,...v}:c));
  const add=()=>{const c=newCard();put([...cards,c]);setFocusId(c.id+"p");};
  const remove=(id)=>put(cards.filter(c=>c.id!==id));
  const ask=async(c)=>{
    const p=stripBold(c.p).trim();
    if(!p||c.t.trim()||asked.current[c.id]===p) return;
    asked.current[c.id]=p;
    const r=await suggest([p],[]).catch(()=>[]);
    if(asked.current[c.id]!==p) return;
    if(r[0]?.text) setSugs(m=>({...m,[c.id]:{for:p,text:r[0].text}}));   // 새 제안이 없으면 이전 제안을 그대로 둠
  };
  const filled=cards.filter(c=>c.p.trim()||c.t.trim()).length;
  const save=async()=>{if(!filled||busy)return;setBusy(true);try{await onSave();}catch(e){}finally{setBusy(false);}};
  return(
    <div role="dialog" aria-modal="true" aria-label="레슨런 쓰기" className="sheet push" style={{zIndex:85}}>
      <header className="navbar scrolled">
        <div className="navbar-in">
          <button className="btn glass-ico" onClick={onClose} aria-label="닫기"><Chevron dir="l" size={20}/></button>
          <span className="nav-title">레슨런</span>
          <button className="btn txt strong" style={{justifySelf:"end"}} disabled={!filled||busy} onClick={save}>{busy?"저장 중":"저장"}</button>
        </div>
      </header>
      <div className="wrap" style={{paddingTop:4}}>
        <p className="subtitle" style={{margin:"0 4px 4px"}}>{dateLabel}</p>
        {cards.map((c,i)=>{
          const sg=sugs[c.id], showSug=sg&&!c.t.trim()&&closed[c.id]!==sg.text;
          return(
          <section key={c.id} className="lcard" aria-label={`레슨런 ${i+1}`}>
            <div className="lfield">
              <div className="lfield-head">
                <span className="lfield-label">상황/문제</span>
                {/* 고치는 중인 레슨런(single의 첫 카드)은 지우지 않음 — 삭제는 맨 아래 '레슨런 삭제'로 */}
                {!(single&&i===0)&&(cards.length>1||c.p||c.t)&&<button className="btn line-x" aria-label={`레슨런 ${i+1} 지우기`} onClick={()=>remove(c.id)}>×</button>}
              </div>
              <RichField ref={el=>{refs.current[c.id+"p"]=el;}} value={c.p}
                placeholder="있었던 상황이나 문제를 구체적으로" label={`상황/문제 ${i+1}`}
                onChange={v=>patch(c.id,{p:v.slice(0,1000)})} onBlur={()=>ask(c)} onEnter={()=>setFocusId(c.id+"t")}/>
            </div>
            <div className="lfield">
              <div className="lfield-head"><span className="lfield-label">해볼 것</span></div>
              <RichField ref={el=>{refs.current[c.id+"t"]=el;}} value={c.t}
                placeholder={showSug?"직접 쓰거나 아래 제안을 넣어요":"다음에 바꿔 볼 행동"} label={`해볼 것 ${i+1}`}
                onChange={v=>patch(c.id,{t:v.slice(0,1000)})}
                onEnter={()=>{
                  if(i===cards.length-1){if(c.p.trim()||c.t.trim())add();}else setFocusId(cards[i+1].id+"p");}}/>
              {showSug&&
                <div className="lsug" role="group" aria-label="해볼 것 제안">
                  <div className="lsug-label">제안</div>
                  <div className="lsug-text">{sg.text}</div>
                  <div style={{display:"flex",gap:8,marginTop:10}}>
                    <button className="btn pill blue" onClick={()=>patch(c.id,{t:sg.text})}>넣기</button>
                    <button className="btn pill" onClick={()=>setClosed(m=>({...m,[c.id]:sg.text}))}>닫기</button>
                  </div>
                </div>}
            </div>
          </section>);})}
        <button className="btn ladd" onClick={add}><span className="add-ico" aria-hidden="true"/>레슨런 추가</button>
        {onDelete&&<div className="cells" style={{marginTop:24}}>
          <button className="btn cell tap" style={{color:"var(--red)"}} onClick={onDelete}><div className="cell-body">레슨런 삭제</div></button></div>}
      </div>
    </div>
  );
}
/* 우선순위 태그 — 핵심 초록·보통 회색·Backlog 옅은 회색, 그 밖은 노션 색 (개구리 모양은 할 일 줄의 체크 자리에) */
function PrioTag({name,color,as,...rest}){
  const core=name==="핵심";
  /* 핵심 = 초록, 보통 = 회색 채움, Backlog(예전 낮음) = 더 옅은 회색 채움, 그 밖(높음 등) = 노션 색 */
  const look=core?"c-green":name==="보통"?"c-default":(name==="Backlog"||name==="낮음")?"line":"c-"+(NOTION_COLORS.includes(color)?color:"default");
  const cls=(as==="button"?"btn ":"")+"tag "+look;
  const body=name;
  return as==="button"?<button className={cls} {...rest}>{body}</button>:<span className={cls} {...rest}>{body}</span>;
}
/* 먹은 개구리 더미 — 요약 카드의 그림 자리(96×56)는 그대로, 5마리마다 줄을 늘리고 개구리를 작게 (최대 4줄·20마리).
   오른쪽 아래 기준, 한 마리씩 좌르륵 튀어나옴 */
function FrogPile({n}){
  const shown=Math.min(n,20), rows=Math.max(1,Math.ceil(shown/5)), size=[18,16,14,12][rows-1];
  const lines=Array.from({length:rows},(_,r)=>Array.from({length:Math.min(5,shown-r*5)},(_,c)=>r*5+c));
  return(
    <span className="frog-pile" role="img" aria-label={`먹은 개구리 ${n}개`}>
      {lines.map((ln,r)=>(
        <span key={r} className="frog-line">
          {ln.map(i=><span key={i} className="frog-pop" style={{animationDelay:`${i*45}ms`}}><Frog eaten size={size}/></span>)}
        </span>))}
    </span>);
}
/* 개구리 — 먹음(끝낸 핵심 과업) = 초록 채움 + 흰 눈·입, 남음 = 회색 선 */
const FROG="M7.6 4.6a2.9 2.9 0 0 1 2.7 1.9h3.4a2.9 2.9 0 1 1 4.6 3.1c1.6 1.2 2.6 2.9 2.6 4.8 0 3.4-3.7 5.4-8.9 5.4s-8.9-2-8.9-5.4c0-1.9 1-3.6 2.6-4.8a2.9 2.9 0 0 1 1.9-5z";
function Frog({eaten,size=20}){
  return <svg className={"frog"+(eaten?" eaten":"")} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path className="frog-body" d={FROG}/>
    <circle className="frog-eye" cx="7.6" cy="7.5" r="1.1"/><circle className="frog-eye" cx="16.4" cy="7.5" r="1.1"/>
    <path className="frog-mouth" d="M9 15c1.8 1 4.2 1 6 0"/>
  </svg>;
}
const STAR="M12 2.8l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.6l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z";
function StarSvg({size=20}){
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={STAR} strokeWidth="1.4" strokeLinejoin="round"/></svg>;
}
function Stars({n,size=13}){
  return <span className="stars" role="img" aria-label={`${n}점`}>
    {[1,2,3,4,5].map(i=><span key={i} className={i<=n?"on":undefined}><StarSvg size={size}/></span>)}</span>;
}

/* ── 하루 평점 추이 ── 최근 4주 매일 막대 (높이 = 점수) + 이번 주 평균 */
function RatingTrend({ratings,today}){
  const curMon=mondayOf(fromISO(today));
  const weeks=[3,2,1,0].map(i=>weekDatesFrom(addDays(curMon,-7*i)));
  const avg=(ds)=>{const v=ds.map(d=>ratings[d]).filter(Boolean);return v.length?(v.reduce((a,b)=>a+b,0)/v.length):null;};
  const cur=avg(weeks[3]);
  const f=(v)=>v==null?"–":v.toFixed(1);
  const W=560,H=72,G=18,BW=(W-G*3)/28-4;
  return(
    <div className="card">
      <div className="card-head" style={{color:"var(--orange)"}}><Icon name="star" size={16}/>이번 주 평점</div>
      <div className="value"><span className="num">{f(cur)}</span>{cur!=null&&<small>점</small>}</div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{display:"block",marginTop:14}} aria-hidden="true">
        {weeks.map((ds,wi)=>ds.map((d,di)=>{
          const x=wi*((W-G*3)/4+G)+di*((W-G*3)/28)+2, v=ratings[d]||0, h=v?Math.max(5,(H-2)*v/5):4;
          return <rect key={d} x={x} y={H-h} width={BW} height={h} rx="3"
            fill={d>today?"transparent":v?"var(--orange)":"var(--fill)"}><title>{`${d} ${v?v+"점":"기록 없음"}`}</title></rect>;
        }))}
      </svg>
      <div className="axis" style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",columnGap:G/W*100+"%"}}>
        {weeks.map((ds,i)=><span key={i} className={i===3?"on":undefined}>{i===3?"이번 주":`${fromISO(ds[0]).getMonth()+1}/${fromISO(ds[0]).getDate()}`}</span>)}
      </div>
    </div>
  );
}

/* ── 레슨런 편집 — 작성 화면과 같은 시트에 카드 한 장 ── */
/* 레슨런 고치기 — 첫 카드는 이 레슨런, '레슨런 추가'로 붙인 카드는 같은 날짜의 새 레슨런으로 저장 */
function LessonEditSheet({lesson,suggest,onClose,onSave,onAdd,onDelete}){
  const [draft,setDraft]=useState({cards:[{id:"e"+lesson.id,p:lesson.text||"",t:lesson.try||""}]});
  const d=fromISO(lesson.date);
  return <LessonEditor single dateLabel={`${d.getMonth()+1}월 ${d.getDate()}일 ${wdOf(lesson.date)}요일`} draft={draft} setDraft={setDraft}
    suggest={suggest} onClose={onClose} onDelete={onDelete}
    onSave={async()=>{const [c,...more]=draft.cards;
      const items=more.filter(x=>x.p.trim()||x.t.trim()).map(x=>({problem:x.p.trim(),try:x.t.trim()}));
      if(items.length) await onAdd(items,lesson.date);   // 실패하면 여기서 멈추고 시트는 그대로
      await onSave(c.p.trim(),c.t.trim());}}/>;
}

/* 여러 줄 글 — 불릿(- • * ·)·번호(1. 1))로 시작하는 줄이 2개 이상이면 불릿 목록으로, 아니면 줄바꿈만 살림 */
const BULLET=/^\s*(?:[-•*·]|\d+[.)])\s+/;
const Bold=({text})=>splitBold(text).map((s,i)=>s.bold?<strong key={i}>{s.t}</strong>:<React.Fragment key={i}>{s.t}</React.Fragment>);
function Lines({text}){
  const lines=String(text||"").split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  if(lines.filter(l=>BULLET.test(l)).length>=2)
    return <ul className="lbullets">{lines.map((l,i)=><li key={i}><Bold text={l.replace(BULLET,"")}/></li>)}</ul>;
  return lines.map((l,i)=><div key={i}><Bold text={l}/></div>);
}

/* ── 굵게 쓸 수 있는 입력칸 — 글자를 고르고 ⌘B(Ctrl+B)로 굵게. 값은 **굵게** 표기로 주고받음 ──
   붙여 넣기는 글자만, Enter는 onEnter(다음 칸), Shift+Enter는 줄바꿈 */
const esc=(t)=>t.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const mdToHtml=(md)=>String(md||"").split("\n").map(line=>splitBold(line).map(s=>s.bold?`<b>${esc(s.t)}</b>`:esc(s.t)).join("")).join("<br>");
function htmlToMd(root){
  let out="";
  const walk=(n,bold)=>{
    if(n.nodeType===3){const t=n.nodeValue.replace(/\u00a0/g," ");out+=bold&&t.trim()?`**${t}**`:t;return;}
    if(n.nodeType!==1)return;
    const tag=n.tagName, b=bold||tag==="B"||tag==="STRONG"||Number(n.style?.fontWeight)>=600;
    if(tag==="BR"){out+="\n";return;}
    if((tag==="DIV"||tag==="P")&&out&&!out.endsWith("\n"))out+="\n";
    n.childNodes.forEach(c=>walk(c,b));
  };
  root.childNodes.forEach(c=>walk(c,false));
  return out.replace(/\*\*\*\*/g,"").replace(/\n+$/,"");
}
const RichField=React.forwardRef(function RichField({value,onChange,onBlur,onEnter,placeholder,label,multiline},ref){
  const el=useRef(null), last=useRef(null);
  React.useImperativeHandle(ref,()=>({focus:()=>{const d=el.current;if(!d)return;d.focus();
    const r=document.createRange();r.selectNodeContents(d);r.collapse(false);const s=window.getSelection();s.removeAllRanges();s.addRange(r);},
    scrollIntoView:(o)=>el.current?.scrollIntoView(o)}));
  /* 밖에서 값이 바뀐 경우(제안 넣기 등)에만 내용을 다시 그림 — 입력 중엔 건드리지 않음 */
  useEffect(()=>{if(el.current&&value!==last.current){el.current.innerHTML=mdToHtml(value);last.current=value;}},[value]);
  const sync=()=>{const md=htmlToMd(el.current);last.current=md;onChange(md);};
  return <div ref={el} className="ta line rich" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true"
    aria-label={label} data-placeholder={placeholder} data-empty={!value?"1":undefined}
    onInput={sync} onBlur={onBlur}
    onPaste={e=>{e.preventDefault();document.execCommand("insertText",false,e.clipboardData.getData("text/plain"));}}
    onKeyDown={e=>{
      if((e.metaKey||e.ctrlKey)&&(e.key==="b"||e.key==="B")){e.preventDefault();document.execCommand("bold");sync();return;}
      if((e.metaKey||e.ctrlKey)&&/^[iu]$/i.test(e.key)){e.preventDefault();return;}   // 기울임·밑줄은 쓰지 않음
      if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();
        /* multiline: 엔터도 줄바꿈 (주간 회고 메모) */
        if(e.shiftKey||multiline){document.execCommand("insertLineBreak");sync();}else onEnter?.();}
    }}/>;
});

/* ── 주간 리포트 — 그라데이션 위 네 장(스토리처럼). 오른쪽을 누르면 다음, 왼쪽은 이전 ──
   1 이번 주 목표·개구리  2 이번 주 루틴(루틴마다 횟수·지난주 대비·연속)  3 해볼 것 테마  4 이번 주 인사이트(레슨런 전체 요약, AI 또는 규칙) */
/* 루틴 한 줄 회고 — 한 번도 못 함 / 지난주 대비 / 계속 잘함 / 목표 채움 순으로 하나 */
/* 루틴 한 줄 회고 — 말 걸듯이. 같은 말이 줄줄이 반복되지 않게 루틴 이름으로 표현을 골라 씀 */
const pick=(name,arr)=>arr[[...String(name)].reduce((n,c)=>n+c.charCodeAt(0),0)%arr.length];
function routineNote(r){
  const left=r.t-r.c;
  if(r.c===0&&r.dueSoFar>0) return "이번 주엔 한 번도 못 했어요. 포기한 건 아니죠?";
  if(r.c>=r.t&&r.streak>=2) return pick(r.name,[`${r.streak}주째 빠짐없이 했어요. 이제 완전히 몸에 붙었네요.`,`${r.streak}주 연속이에요. 이 리듬 그대로 가요.`]);
  if(r.c>=r.t) return r.fresh?pick(r.name,["첫 주부터 하루도 안 빠졌어요. 시작이 아주 좋아요.","시작하자마자 꽉 채웠어요."])
    :pick(r.name,["이번 주는 하루도 안 빠졌어요.","목표를 꽉 채운 한 주였어요."]);
  if(r.fresh) return pick(r.name,[`이번 주 ${r.c}번으로 시작했어요. 다음 주엔 ${Math.min(r.t,r.c+1)}번을 노려 봐요.`,`첫 주 ${r.c}번, 출발은 했어요. 이제 횟수를 조금씩 늘려 봐요.`]);
  if(r.c>r.pc) return pick(r.name,[`지난주(${r.pc}번)보다 ${r.c-r.pc}번 더 챙겼어요. 점점 붙고 있어요.`,`지난주보다 늘었어요. ${left}번만 더 하면 꽉 채워요.`]);
  if(r.c<r.pc) return pick(r.name,[`지난주엔 ${r.pc}번이었는데 이번 주엔 ${r.c}번이에요. 바쁜 한 주였나요?`,`지난주보다 ${r.pc-r.c}번 줄었어요. 어디서 밀렸는지 한번 볼까요?`]);
  return pick(r.name,[`지난주처럼 ${r.c}번 했어요. 하루만 더 해 볼까요?`,`${r.c}번에서 멈춰 있어요. ${left}번 남았어요.`]);
}
/* 루틴 장 머리말 — 한 주를 한 문장으로 */
function routineHeadline(rs){
  const full=rs.filter(r=>r.c>=r.t), zero=rs.filter(r=>r.c===0&&r.dueSoFar>0);
  if(!rs.length) return "";
  if(full.length===rs.length) return "모든 루틴을 꽉 채웠어요";
  if(full.length) return `${rs.length}개 중 ${full.length}개는 꽉 채웠어요`;
  if(zero.length===rs.length) return "루틴을 쉬어 간 한 주였어요";
  return "조금씩은 챙긴 한 주였어요";
}
function WeeklyReport({mon,label,lessons,big=[],core,routines=[],coreByDay={},mode,onClose}){
  const [page,setPage]=useState(0);
  const [showRaw,setShowRaw]=useState(false);   // 인사이트 장에서 레슨런 원문 펼침
  const [rep,setRep]=useState(null);   // { themes, focus }
  const N=4;
  const key=`${mon}:${lessons.map(l=>l.id+(l.try||"").length).join(",")}`;
  useEffect(()=>{
    let alive=true;
    try{const c=JSON.parse(LS.get("wr_reports4")||"{}")[key];if(c){setRep(c);return;}}catch{}
    const items=lessons.filter(l=>l.text||l.try).map(l=>({date:l.date,problem:stripBold(l.text),try:stripBold(l.try)}));
    /* Claude가 만든 리포트만 기기에 저장 — 규칙 결과는 다음에 열 때 다시 물어봄 */
    const done=(r,source)=>{if(!alive)return;setRep(r);if(source!=="ai")return;
      try{const all=JSON.parse(LS.get("wr_reports4")||"{}");all[key]=r;LS.set("wr_reports4",JSON.stringify(all));}catch{}};
    const ctx={coreByDay,routines:routines.map(r=>({name:r.name,cnt:r.c,prev:r.pc,target:r.t}))};
    if(mode==="notion") api("/api/report",{method:"POST",body:JSON.stringify({week:label,lessons:items,ctx})})
      .then(r=>done({themes:r.themes||[],insight:r.insight},r.source),()=>done(reportByRules(items,ctx)));
    else done(reportByRules(items,ctx));
    return()=>{alive=false;};
  },[key]);
  useEffect(()=>{
    const k=(e)=>{if(e.key==="Escape"){e.stopPropagation();onClose();}
      if(e.key==="ArrowRight")setPage(p=>Math.min(N-1,p+1));if(e.key==="ArrowLeft")setPage(p=>Math.max(0,p-1));};
    document.addEventListener("keydown",k,true);return()=>document.removeEventListener("keydown",k,true);
  },[onClose]);
  /* 열려 있는 동안 뒤 화면 스크롤과 스크롤바 자리(gutter)를 없애 그라데이션이 화면 끝까지 차게 */
  useEffect(()=>{const h=document.documentElement.style,prev=[h.overflow,h.scrollbarGutter];
    h.overflow="hidden";h.scrollbarGutter="auto";return()=>{h.overflow=prev[0];h.scrollbarGutter=prev[1];};},[]);
  const tap=(e)=>{const r=e.currentTarget.getBoundingClientRect();
    if(e.clientX-r.left<r.width*.3)setPage(p=>Math.max(0,p-1));else if(page<N-1)setPage(p=>p+1);};
  const st=(i)=>({animationDelay:`${120+i*110}ms`});
  return(
    <div role="dialog" aria-modal="true" aria-label={`${label} 주간 리포트`} className="rp">
      <div className="rp-bg" aria-hidden="true"/>
      <div className="rp-top">
        <div className="rp-bars">{Array.from({length:N},(_,i)=><span key={i} className={i<page?"done":i===page?"on":undefined}/>)}</div>
        <div className="rp-head"><span>FrogBox · {label}</span>
          <button className="btn rp-x" aria-label="닫기" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2 2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg></button></div>
      </div>
      <div className="rp-stage" onClick={tap} aria-live="polite">
        {page===0&&big.length>0&&<div key="p0b" className="rp-page">
          <p className="rp-k rp-in" style={st(0)}>이번 주 목표</p>
          <h2 className="rp-big rp-in" style={st(1)}>{big.filter(t=>t.done).length}<small>/{big.length}개</small></h2>
          {big.map((t,i)=>(
            <div key={t.id} className="rp-card rp-big-row rp-in" style={st(i+2)}>
              <span className="frog-pop" style={{animationDelay:`${400+i*120}ms`}}><Frog eaten={t.done} size={34}/></span>
              <span className={t.done?undefined:"rp-left"}>{t.title}</span></div>))}
          <p className="rp-sub rp-in" style={st(big.length+2)}>{`작은 개구리는 ${core.total}개 중 ${core.done}개 먹었어요`}</p>
        </div>}
        {page===0&&!big.length&&<div key="p0" className="rp-page">
          <p className="rp-k rp-in" style={st(0)}>이번 주 개구리</p>
          <h2 className="rp-big rp-in" style={st(1)}>{core.total?<>{core.done}<small>/{core.total}개</small></>:"없었어요"}</h2>
          {core.done>0&&<div className="rp-frogs">{Array.from({length:Math.min(core.done,20)},(_,i)=>
            <span key={i} className="frog-pop" style={{animationDelay:`${300+i*70}ms`}}><Frog eaten size={44}/></span>)}</div>}
          <p className="rp-sub rp-in" style={st(3)}>{core.total?(core.done===core.total?"핵심 과업을 다 먹었어요":`핵심 과업 ${core.total-core.done}개가 남았어요`):"이번 주엔 핵심 과업이 없었어요"}</p>
        </div>}
        {page===1&&<div key="p1" className="rp-page">
          {/* 루틴 회고 — 한 문장 머리말 + 꽉 채움 / 조금만 더 / 다시 시작해 봐요 로 묶어서, 말 걸듯 한 줄씩 */}
          <p className="rp-k rp-in" style={st(0)}>이번 주 루틴</p>
          {!routines.length?<p className="rp-sub rp-in" style={st(1)}>아직 루틴이 없어요</p>
            :<h2 className="rp-focus rp-in" style={st(1)}>{routineHeadline(routines)}</h2>}
          {[["꽉 채웠어요",r=>r.c>=r.t],["조금만 더",r=>r.c>0&&r.c<r.t],["다시 시작해 봐요",r=>r.c===0]].map(([title,f],gi)=>{
            const rs=routines.filter(f); if(!rs.length) return null;
            return(
              <div key={title} className="rp-card rp-in rp-rgroup" style={st(gi+2)}>
                <div className="rp-gt">{title}</div>
                {rs.map(r=>(
                  <div key={r.id} className="rp-rrow">
                    <div className="rp-rhead"><span className="rp-rname">{r.name}</span>
                      <span className="rp-dots" aria-label={`${r.t}번 중 ${Math.min(r.c,r.t)}번`}>{r.days.map(x=><span key={x.d} className={x.on?"on":x.future?"future":undefined}/>)}</span></div>
                    <div className="rp-note">{routineNote(r)}</div>
                  </div>))}
              </div>);})}
        </div>}
        {page===2&&<div key="p2" className="rp-page">
          <p className="rp-k rp-in" style={st(0)}>이번 주 해볼 것</p>
          {!rep?<div className="rp-card rp-in" style={st(1)}><div className="sk rp-sk" style={{width:"40%"}}/><div className="sk rp-sk" style={{width:"85%",marginTop:12}}/><div className="sk rp-sk" style={{width:"70%",marginTop:8}}/></div>
            :rep.themes.map((t,i)=>(
              <div key={t.title} className="rp-card rp-in" style={st(i+1)}>
                <div className="rp-ct">{t.title}<span className="num">{t.items.length}</span></div>
                <ul className="lbullets">{t.items.map((x,j)=><li key={j}>{x}</li>)}</ul>
              </div>))}
        </div>}
        {page===3&&<div key="p3" className="rp-page">
          {/* 마지막 장 — 레슨런 전체(상황/문제 + 해볼 것)를 다시 읽고 정리한 요약과 인사이트 */}
          <p className="rp-k rp-in" style={st(0)}>이번 주 인사이트</p>
          {rep?.insight?<>
            <h2 className="rp-focus rp-in" style={st(1)}>{rep.insight.headline}</h2>
            {rep.insight.points.map((x,i)=><div key={i} className="rp-card rp-in" style={st(i+2)}>{x}</div>)}
            {/* 근거가 된 레슨런을 작게 펼쳐 보기 */}
            {lessons.length>0&&<div className="rp-in" style={st(rep.insight.points.length+2)} onClick={e=>e.stopPropagation()}>
              <button className="btn rp-more" aria-expanded={showRaw} onClick={()=>setShowRaw(v=>!v)}>
                {showRaw?"레슨런 접기":`이번 주 레슨런 ${lessons.length}개 보기`}<Chevron dir="r" size={12}/></button>
              {showRaw&&<div className="rp-raw">{lessons.map(l=>(
                <div key={l.id} className="rp-raw-row">
                  <span className="rp-raw-d">{fromISO(l.date).getMonth()+1}/{fromISO(l.date).getDate()} {wdOf(l.date)}</span>
                  <div className="rp-raw-t">{l.text&&<Lines text={l.text}/>}{l.try&&<div className="rp-raw-try">↳ <div><Lines text={l.try}/></div></div>}</div>
                </div>))}</div>}
            </div>}</>
            :<div className="rp-card rp-in" style={st(1)}><div className="sk rp-sk" style={{width:"80%"}}/><div className="sk rp-sk" style={{width:"60%",marginTop:10}}/></div>}
          <button className="btn rp-done rp-in" style={st((rep?.insight?.points.length||1)+2)} onClick={(e)=>{e.stopPropagation();onClose();}}>좋아요</button>
        </div>}
      </div>
      {page<N-1&&<p className="rp-hint" aria-hidden="true">누르면 다음</p>}
    </div>
  );
}

/* ── 레슨런 목록 ── 날짜별로 묶고(날짜는 그룹 머리에 한 번), 줄 = 상황/문제 + 해볼 것 한 줄. 누르면 편집 시트 */
/* 레슨런 줄 — 읽기 전용(참고 모달)에선 누를 수 없는 줄로 */
const LessonRow=({readOnly,onClick,children})=>readOnly
  ? <div className="cell" style={{alignItems:"flex-start"}}>{children}</div>
  : <button className="btn cell tap" style={{alignItems:"flex-start"}} onClick={onClick}>{children}</button>;
function LessonsList({lessons,today,onOpen,readOnly}){
  const groups=[];
  for(const l of [...lessons].sort((a,b)=>a.date<b.date?1:a.date>b.date?-1:0)){
    let g=groups[groups.length-1]; if(!g||g.date!==l.date){g={date:l.date,items:[]};groups.push(g);} g.items.push(l);
  }
  if(!groups.length) return <p className="group-foot" style={{marginTop:20}}>{readOnly?"이번 주 레슨런이 없어요":"아직 레슨런이 없어요. 오른쪽 위 +로 남길 수 있어요."}</p>;
  const label=(iso)=>{const x=fromISO(iso);return `${iso===today?"오늘 · ":""}${x.getMonth()+1}월 ${x.getDate()}일 ${wdOf(iso)}요일`;};
  return groups.map(g=>(
    <section key={g.date} className="group">
      <div className="group-head small"><h2>{label(g.date)}</h2></div>
      <div className="cells">
        {g.items.map(l=>(
          <LessonRow key={l.id} readOnly={readOnly} onClick={()=>onOpen?.(l)}>
            <div className="cell-body" style={{alignItems:"flex-start",padding:"12px 16px 12px 0"}}>
              <div className="cell-main">
                {/* 해볼 것이 레슨런의 핵심 — 상자로 강조하고, 상황/문제는 그 위에 보조 글자로. '해볼 것' 글자 대신 ↳ 표시 */}
                {l.text&&<div className="lprob" style={{lineHeight:1.4}}><Lines text={l.text}/></div>}
                {l.try&&<div className={"ltry"+(l.text?"":" solo")}>
                  <svg className="ltry-ico" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 2v4.5A2.5 2.5 0 0 0 5.5 9H11M8.5 6.5 11 9l-2.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  <div style={{minWidth:0,flex:1}}><span className="sr-only">해볼 것: </span><Lines text={l.try}/></div></div>}
              </div>
              {!readOnly&&<span className="disclosure" style={{marginTop:2}}><Chevron size={14}/></span>}
            </div>
          </LessonRow>))}
      </div>
    </section>));
}

const CSS=`
  @import url('https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.css');
  /* Apple 시스템 앱 — iOS 시스템 색·SF 글꼴(Apple 기기), 그 외 기기는 Pretendard */
  :root{
    --bg:#F2F2F7;--cell:#FFFFFF;--label:#000000;--label2:rgba(60,60,67,.6);--label3:rgba(60,60,67,.3);
    --sep:rgba(60,60,67,.29);--fill:rgba(120,120,128,.16);--fill2:rgba(120,120,128,.08);--gray2:#AEAEB2;--gray3:#C7C7CC;
    --gray4:#D1D1D6;--blue:#007AFF;--blue-rgb:0,122,255;--green:#34C759;--orange:#FF9500;--red:#FF3B30;--purple:#AF52DE;
    --bar:rgba(249,249,249,.86);--bar-top:rgba(242,242,247,.9);--bg-0:rgba(242,242,247,0);
    --glass:rgba(255,255,255,.72);--glass-edge:rgba(0,0,0,.06);--purple-rgb:175,82,222;--banner:#FFF4E0;--banner-ink:#9A5B00;
    /* 주간 리포트 그라데이션 (건강 앱 요약 위쪽처럼 분홍·보라·하늘·민트) */
    --rp-1:#FFB3C7;--rp-2:#D6B8FF;--rp-3:#A9D4FF;--rp-4:#B8F0DC;--rp-base:#F7F3FF;--rp-ink:#1C1433;--rp-ink2:rgba(28,20,51,.62);
    --rp-glass:rgba(255,255,255,.55);--rp-edge:rgba(255,255,255,.7);
    color-scheme:light;
  }
  html[data-mode="life"]{--bg:#101113;--cell:#1C1D20;--label:#F5F5F7;--label2:rgba(235,235,245,.62);--label3:rgba(235,235,245,.3);--sep:rgba(84,84,88,.65);--fill:rgba(120,120,128,.32);--fill2:rgba(120,120,128,.16);--gray2:#636366;--gray3:#48484A;--gray4:#3A3A3C;--blue:#0A84FF;--blue-rgb:10,132,255;--green:#30D158;--orange:#FF9F0A;--red:#FF453A;--purple:#BF5AF2;--bar:rgba(22,22,24,.82);--bar-top:rgba(16,17,19,.9);--bg-0:rgba(16,17,19,0);--glass:rgba(44,44,46,.7);--glass-edge:rgba(255,255,255,.08);--purple-rgb:191,90,242;--banner:#2E2310;--banner-ink:#FFC56B;--rp-1:#8A2E5C;--rp-2:#4B2C8F;--rp-3:#1F4E8C;--rp-4:#1D6B5A;--rp-base:#120E1F;--rp-ink:#FFF;--rp-ink2:rgba(255,255,255,.7);--rp-glass:rgba(255,255,255,.12);--rp-edge:rgba(255,255,255,.16);color-scheme:dark}
  @media(prefers-color-scheme:dark){:root:not([data-mode="work"]):not([data-mode="life"]){
    --bg:#000000;--cell:#1C1C1E;--label:#FFFFFF;--label2:rgba(235,235,245,.6);--label3:rgba(235,235,245,.3);
    --sep:rgba(84,84,88,.65);--fill:rgba(120,120,128,.32);--fill2:rgba(120,120,128,.16);--gray2:#636366;--gray3:#48484A;
    --gray4:#3A3A3C;--blue:#0A84FF;--blue-rgb:10,132,255;--green:#30D158;--orange:#FF9F0A;--red:#FF453A;--purple:#BF5AF2;
    --bar:rgba(22,22,24,.82);--bar-top:rgba(0,0,0,.86);--bg-0:rgba(0,0,0,0);
    --glass:rgba(44,44,46,.7);--glass-edge:rgba(255,255,255,.08);--purple-rgb:191,90,242;--banner:#2E2310;--banner-ink:#FFC56B;
    --rp-1:#8A2E5C;--rp-2:#4B2C8F;--rp-3:#1F4E8C;--rp-4:#1D6B5A;--rp-base:#120E1F;--rp-ink:#FFFFFF;--rp-ink2:rgba(255,255,255,.7);
    --rp-glass:rgba(255,255,255,.12);--rp-edge:rgba(255,255,255,.16);
    color-scheme:dark;
  }}
  *{box-sizing:border-box}
  html,body{margin:0;background:var(--bg);max-width:100%;overflow-x:clip}
  html{scrollbar-gutter:stable both-edges}   /* 탭마다 길이가 달라 스크롤바가 생겼다 없어지며 화면이 밀리던 것 방지 */
  .app{min-height:100vh;color:var(--label);font-size:17px;line-height:1.3;letter-spacing:-0.01em;-webkit-font-smoothing:antialiased;
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Apple SD Gothic Neo","Pretendard",system-ui,sans-serif}
  .num{font-variant-numeric:tabular-nums}
  button,input,textarea{font-family:inherit;color:inherit;letter-spacing:inherit}
  .wrap{max-width:600px;margin:0 auto;padding:0 max(16px,env(safe-area-inset-left)) calc(112px + env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-right))}

  /* 위쪽 막대 — 처음엔 투명, 스크롤하면 반투명 + 작은 제목 + 가는 선 */
  /* 위쪽 막대 — 선 없이 바탕색에서 아래로 흐려짐 (상태 바도 같은 바탕색) */
  .navbar{position:sticky;top:0;z-index:20;padding-top:env(safe-area-inset-top);
    background:linear-gradient(var(--bg) 0,var(--bg) 62%,var(--bg-0) 100%)}
  .navbar-in{max-width:600px;margin:0 auto;height:44px;padding:0 8px 0 16px;display:grid;grid-template-columns:1fr auto 1fr;align-items:center}

  .nav-title{font-size:17px;font-weight:600;opacity:0;transition:opacity .2s;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:56vw}
  .navbar.scrolled .nav-title{opacity:1}
  .nav-actions{display:flex;align-items:center;gap:2px}
  .mode-switch{justify-self:start;border-radius:999px;background:var(--fill2);padding:7px 12px;font-size:13px;font-weight:700;color:var(--label2)}
  .large-title{font-size:34px;font-weight:700;letter-spacing:.01em;line-height:1.2;margin:2px 0 0}
  .subtitle{font-size:15px;color:var(--label2);margin:2px 0 0}

  .btn{cursor:pointer;-webkit-tap-highlight-color:transparent;border:none;background:none;padding:0}
  .btn:disabled{opacity:.3;cursor:default}
  .btn.txt{color:var(--blue);font-size:17px;padding:6px 8px;text-decoration:none}
  .btn.txt.strong{font-weight:600}
  .group-side .btn.txt{font-size:15px;padding:0 0 0 12px}
  .btn.nav-ico{color:var(--label);width:40px;height:40px;display:flex;align-items:center;justify-content:center;border-radius:20px}
  .navbar .btn.nav-ico,.btn.glass-ico{background:var(--glass);box-shadow:0 1px 6px rgba(0,0,0,.07),inset 0 0 0 .5px var(--glass-edge);
    -webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px)}
  .nav-actions{gap:8px!important}
  .btn.glass-ico{color:var(--label);width:40px;height:40px;display:flex;align-items:center;justify-content:center;border-radius:20px;justify-self:start}
  .btn.filled{background:var(--blue);color:#fff;font-size:17px;font-weight:600;border-radius:999px;padding:15px 18px}
  .btn:focus-visible,.hit:focus-visible,.cell.tap:focus-visible{outline:2px solid var(--blue);outline-offset:2px;border-radius:8px}

  .banner{background:var(--banner);color:var(--banner-ink);border-radius:20px;padding:12px 16px;font-size:15px;line-height:1.4;margin-top:14px}

  /* 인셋 그룹 목록 */
  .group{margin-top:26px}
  .group-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:0 4px 8px 4px}
  .group-head h2{font-size:22px;font-weight:700;margin:0;letter-spacing:.01em}
  .group-head.small{padding:0 16px 6px}
  .group-head.small h2{font-size:15px;font-weight:400;color:var(--label2)}
  .group-side{display:flex;align-items:baseline;font-size:15px;color:var(--label2)}
  .group-foot{font-size:13px;color:var(--label2);margin:8px 16px 0;line-height:1.4}
  .cells{background:var(--cell);border-radius:26px;overflow:hidden}
  .cell{display:flex;align-items:center;gap:14px;width:100%;padding-left:18px;text-align:left;color:inherit;font-size:17px;min-height:52px;position:relative}
  .cell.tap{cursor:pointer;-webkit-tap-highlight-color:transparent;user-select:none}
  .cell.tap:active{background:var(--fill2)}
  .cell-body{flex:1;min-width:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px 14px 0;
    box-shadow:inset 0 -.5px 0 var(--sep)}
  .cell:last-child>.cell-body{box-shadow:none}
  .cell-main{flex:1;min-width:0}
  .cell-title{font-size:17px;word-break:keep-all;line-height:1.3}
  .cell-title.done{color:var(--label2)}
  .cell-sub{font-size:15px;color:var(--label2);margin-top:2px;display:flex;align-items:center;gap:8px}
  .cell-value{font-size:17px;color:var(--label2);flex:0 0 auto}
  .cell-value.met{color:var(--blue)}
  .cell-input{flex:1;min-width:0;border:none;outline:none;background:transparent;font-size:17px;line-height:1.3;height:22px;padding:0}
  .cell-input::placeholder,.ta::placeholder{color:var(--label3)}
  .btn.cell-title.edit{flex:1;text-align:left;cursor:text}
  /* 우선순위 태그 — 노션 선택지 색 팔레트 */
  .tag{flex:0 0 auto;display:inline-flex;align-items:center;gap:3px;font-size:13px;line-height:1;padding:4px 7px;border-radius:5px;color:var(--t-ink);background:var(--t-bg);white-space:nowrap}
  .c-default{--t-bg:rgba(84,72,49,.08);--t-ink:#32302C}.c-gray{--t-bg:#F1F1EF;--t-ink:#787774}.c-brown{--t-bg:#F4EEEE;--t-ink:#976D57}
  .c-orange{--t-bg:#FBECDD;--t-ink:#CC782F}.c-yellow{--t-bg:#FBF3DB;--t-ink:#C29343}.c-green{--t-bg:#EDF3EC;--t-ink:#548164}
  .c-blue{--t-bg:#E7F3F8;--t-ink:#337EA9}.c-purple{--t-bg:#F7F3F8;--t-ink:#9065B0}.c-pink{--t-bg:#FBF2F5;--t-ink:#C14C8A}.c-red{--t-bg:#FDEBEC;--t-ink:#C4554D}
  @media(prefers-color-scheme:dark){
    .tag{--t-ink:rgba(255,255,255,.86)}
    .c-default{--t-bg:#373737}.c-gray{--t-bg:#2F2F2F}.c-brown{--t-bg:#4A3228}.c-orange{--t-bg:#5C3B23}.c-yellow{--t-bg:#564328}
    .c-green{--t-bg:#243D30}.c-blue{--t-bg:#143A4E}.c-purple{--t-bg:#3C2D49}.c-pink{--t-bg:#4E2C3C}.c-red{--t-bg:#522E2A}}
  .disclosure{color:var(--gray3);display:flex;transition:transform .2s}
  .streak{display:inline-flex;align-items:center;gap:2px;color:var(--orange)}
  .lead-ico{width:30px;height:30px;border-radius:9px;color:#fff;display:flex;align-items:center;justify-content:center;flex:0 0 auto}
  .add-ico{width:24px;height:24px;border-radius:50%;background:var(--blue);flex:0 0 auto;position:relative}
  .add-ico::before,.add-ico::after{content:"";position:absolute;left:50%;top:50%;background:#fff;border-radius:1px;transform:translate(-50%,-50%)}
  .add-ico::before{width:12px;height:2px}.add-ico::after{width:2px;height:12px}

  /* 미리 알림 같은 둥근 체크 */
  .hit{display:flex;padding:8px;margin:-8px;cursor:pointer;border-radius:8px}
  .cbox{width:24px;height:24px;border-radius:8px;border:1.5px solid var(--gray3);flex:0 0 auto;display:flex;align-items:center;justify-content:center;
    transition:background .15s,border-color .15s}
  .cbox.on{background:var(--blue);border-color:var(--blue)}
  .cbox.on svg{animation:pop .22s cubic-bezier(.3,1.5,.6,1)}
  @keyframes pop{from{transform:scale(.3)}}

  /* 요약 카드 (건강 앱처럼) */
  .card{background:var(--cell);border-radius:26px;padding:18px 20px 18px;margin-top:12px}
  .card-head{display:flex;align-items:center;gap:6px;font-size:15px;font-weight:600}
  .value{display:flex;align-items:baseline;gap:4px;margin-top:10px}
  .value .num{font-family:ui-rounded,"SF Pro Rounded",-apple-system,"Pretendard",sans-serif;font-size:34px;font-weight:700;line-height:1}
  .value small{font-size:15px;font-weight:600;color:var(--label2)}
  /* 회고 요약 카드 — 건강 앱 요약처럼 넉넉한 둥근 카드 */
  .summary{margin-top:18px;display:flex;flex-direction:column;gap:12px}
  .btn.sum-card{display:block;width:100%;text-align:left;background:var(--cell);border-radius:28px;padding:18px 20px 20px;color:inherit;font-size:17px}
  .btn.sum-card:active{transform:scale(.985);transition:transform .1s}
  .sum-head{display:flex;justify-content:space-between;align-items:center;gap:12px}
  .sum-title{display:flex;align-items:center;gap:6px;font-size:17px;font-weight:600}
  .sum-meta{display:flex;align-items:center;gap:6px;font-size:15px;color:var(--label2)}
  .sum-meta svg{color:var(--gray3)}
  .sum-body{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-top:22px;min-height:56px}
  .sum-value{display:flex;align-items:baseline;gap:4px}
  .sum-value .num{font-family:ui-rounded,"SF Pro Rounded",-apple-system,"Pretendard",sans-serif;font-size:36px;font-weight:700;line-height:1;letter-spacing:-.01em}
  .sum-value small{font-size:17px;font-weight:500;color:var(--label2)}
  .sum-empty{font-size:28px;font-weight:700;line-height:1.1}
  .sum-quote{font-size:19px;font-weight:600;line-height:1.35;margin:0;word-break:keep-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .sum-foot{font-size:15px;color:var(--label2);margin-top:6px}
  .sum-bars{flex:0 0 auto}
  .axis{display:flex;justify-content:space-between;font-size:12px;color:var(--label2)}
  .axis>span{width:0;display:flex;justify-content:center;white-space:nowrap}
  .axis[style*="grid"]>span{width:auto}
  .axis .on{color:var(--label);font-weight:600}
  .mini-list{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;gap:8px}
  .mini-list li{display:flex;gap:12px;font-size:16px;line-height:1.4;word-break:keep-all;white-space:pre-wrap}
  .mini-list li span{color:var(--label2);font-size:15px;flex:0 0 auto}
  .tip{position:absolute;top:0;z-index:2;pointer-events:none;white-space:nowrap;background:var(--cell);border-radius:10px;padding:8px 12px;
    font-size:13px;line-height:1.5;box-shadow:0 4px 20px rgba(0,0,0,.16)}

  .btn.star{line-height:0;padding:2px}
  .btn.star path,.stars path{fill:var(--fill);stroke:none}
  .btn.star.on path,.stars .on path{fill:var(--orange)}
  .btn.star:active svg{transform:scale(.88)}
  .stars{display:inline-flex;gap:1px;line-height:0}
  .day-frogs{display:flex;flex-wrap:wrap;gap:3px;margin-top:6px}
  .frog-stats{display:flex;gap:22px;min-width:0}
  .frog-stat{display:flex;flex-direction:column;gap:4px}
  .frog-stat-k{font-size:13px;font-weight:600;color:var(--label2)}
  .frog-stat-none{font-size:22px;font-weight:700;line-height:36px}
  .frog-pond{flex:0 0 auto;display:flex;flex-direction:column;align-items:flex-end;gap:4px;max-width:104px}
  .pond-big{display:flex;gap:3px}
  .pond-small{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:2px;max-width:96px}
  .tag.line{background:var(--fill2);color:var(--label2)}   /* Backlog: 보통보다 한 단계 옅은 회색 채움 */
  .pin-ico{flex:0 0 auto;color:var(--label3);margin-right:2px}
  .task-frog{display:inline-flex;width:24px;height:24px;margin:0 -1px}
  .big-pile{flex:0 0 auto;display:flex;gap:4px;align-items:flex-end;margin-bottom:2px}
  .rp-big-row{display:flex;align-items:center;gap:12px;font-size:17px;font-weight:600}
  .rp-big-row .rp-left{color:var(--rp-ink2)}
  .btn.big-frog{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;margin-left:-3px}
  .frog-pile{flex:0 0 auto;width:96px;height:56px;display:flex;flex-direction:column;justify-content:flex-end;align-items:flex-end;gap:2px}
  .frog-line{display:flex;gap:2px;width:100%;justify-content:flex-start;padding-left:4px}
  .frog-pop{display:inline-flex;animation:frog-pop .22s cubic-bezier(.3,1.5,.5,1) both}
  @keyframes frog-pop{0%{opacity:0;transform:scale(.4)}70%{opacity:1;transform:scale(1.1)}100%{opacity:1;transform:scale(1)}}
  .frog-count{display:inline-flex;align-items:center;gap:4px}
  .frog .frog-body{fill:none;stroke:var(--gray3);stroke-width:1.6;stroke-linejoin:round}
  .frog .frog-eye{fill:var(--gray3)}
  .frog .frog-mouth{fill:none;stroke:var(--gray3);stroke-width:1.6;stroke-linecap:round}
  .frog.eaten .frog-body{fill:var(--green);stroke:var(--green)}
  .frog.eaten .frog-eye{fill:#fff}
  .frog.eaten .frog-mouth{stroke:#fff}
  .frog-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:14px}
  .btn.rp-entry{position:relative;display:block;width:100%;text-align:left;margin-top:14px;padding:16px 44px 16px 20px;border-radius:26px;color:var(--rp-ink);overflow:hidden;
    background:radial-gradient(120% 140% at 0% 0%,var(--rp-1) 0%,transparent 55%),radial-gradient(120% 140% at 100% 0%,var(--rp-3) 0%,transparent 60%),
      radial-gradient(120% 140% at 50% 100%,var(--rp-2) 0%,transparent 65%),var(--rp-base)}
  .btn.rp-entry:active{transform:scale(.985)}
  .rp-entry-k{display:block;font-size:13px;font-weight:600;color:var(--rp-ink2)}
  .rp-entry-t{display:block;font-size:17px;font-weight:600;margin-top:2px}
  .rp-entry-go{position:absolute;right:18px;top:50%;transform:translateY(-50%);color:var(--rp-ink2)}
  .rp{position:fixed;inset:0;z-index:95;color:var(--rp-ink);background:var(--rp-base);overflow:hidden;animation:rp-open .32s cubic-bezier(.2,.8,.2,1)}
  .rp-bg{position:absolute;inset:-20%;background:radial-gradient(40% 35% at 20% 15%,var(--rp-1),transparent 70%),radial-gradient(45% 40% at 85% 20%,var(--rp-3),transparent 70%),
    radial-gradient(50% 45% at 30% 80%,var(--rp-2),transparent 70%),radial-gradient(40% 35% at 85% 85%,var(--rp-4),transparent 70%);filter:blur(10px);animation:rp-drift 14s ease-in-out infinite alternate}
  .rp-top{position:relative;max-width:600px;margin:0 auto;padding:calc(10px + env(safe-area-inset-top)) 16px 0}
  .rp-bars{display:flex;gap:4px}
  .rp-bars>span{flex:1;height:3px;border-radius:2px;background:var(--rp-glass);overflow:hidden;position:relative}
  .rp-bars>span.done{background:var(--rp-ink)}
  .rp-bars>span.on::after{content:"";position:absolute;inset:0;background:var(--rp-ink);transform-origin:left;animation:rp-bar .5s ease-out both}
  .rp-head{display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:13px;font-weight:600;color:var(--rp-ink2)}
  .btn.rp-x{width:32px;height:32px;border-radius:16px;display:flex;align-items:center;justify-content:center;color:var(--rp-ink);background:var(--rp-glass);box-shadow:inset 0 0 0 .5px var(--rp-edge)}
  .rp-stage{position:relative;max-width:600px;margin:0 auto;height:calc(100% - 70px - env(safe-area-inset-top));padding:0 24px calc(64px + env(safe-area-inset-bottom));overflow-y:auto;cursor:pointer;-webkit-tap-highlight-color:transparent}
  .rp-page{min-height:100%;display:flex;flex-direction:column;justify-content:center;gap:14px;padding:24px 0}
  .rp-in{animation:rp-in .5s cubic-bezier(.2,.8,.2,1) both}
  .rp-k{margin:0;font-size:17px;font-weight:600;color:var(--rp-ink2)}
  .rp-big{margin:0;font-family:ui-rounded,"SF Pro Rounded",-apple-system,"Pretendard",sans-serif;font-size:76px;font-weight:800;line-height:1;letter-spacing:-.02em}
  .rp-big small{font-size:30px;font-weight:700;color:var(--rp-ink2);margin-left:4px}
  .rp-sub{margin:0;font-size:17px;line-height:1.45;color:var(--rp-ink2)}
  .rp-frogs{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}
  .rp-card{background:var(--rp-glass);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);box-shadow:inset 0 0 0 .5px var(--rp-edge);border-radius:22px}
  .rp-card{padding:16px 18px;font-size:16px;line-height:1.45}
  .rp-card .lbullets li::before{color:var(--rp-ink2)}
  .rp-ct{display:flex;justify-content:space-between;font-size:17px;font-weight:700;margin-bottom:8px}
  .rp-ct .num{font-size:15px;color:var(--rp-ink2);font-weight:600}
  .rp-gt{font-size:13px;font-weight:700;color:var(--rp-ink2);margin-bottom:4px}
  .rp-rrow{padding:10px 0}
  .rp-rrow+.rp-rrow{border-top:.5px solid var(--rp-edge)}
  .rp-rhead{display:flex;align-items:center;justify-content:space-between;gap:12px}
  .rp-rname{font-size:16px;font-weight:600;min-width:0}
  .rp-note{margin-top:3px}
  .rp-dots{flex:0 0 auto;display:flex;gap:4px}
  .rp-dots>span{width:8px;height:8px;border-radius:4px;background:var(--rp-glass);box-shadow:inset 0 0 0 1px var(--rp-edge)}
  .rp-dots>span.on{background:var(--green);box-shadow:none}
  .rp-dots>span.future{opacity:.4}
  .rp-note{font-size:15px;color:var(--rp-ink2)}
  .btn.rp-more{display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:600;color:var(--rp-ink2);padding:6px 2px}
  .btn.rp-more svg{transition:transform .2s}
  .btn.rp-more[aria-expanded="true"] svg{transform:rotate(90deg)}
  .rp-raw{margin-top:4px;padding:8px 14px;border-radius:16px;background:var(--rp-glass);box-shadow:inset 0 0 0 .5px var(--rp-edge);font-size:13px;line-height:1.45;color:var(--rp-ink2)}
  .rp-raw-row{display:flex;gap:10px;padding:6px 0}
  .rp-raw-row+.rp-raw-row{border-top:.5px solid var(--rp-edge)}
  .rp-raw-d{flex:0 0 auto;width:42px;font-weight:600}
  .rp-raw-t{min-width:0;flex:1}
  .rp-raw-try{color:var(--rp-ink);display:flex;gap:4px;margin-top:2px}
  .rp-raw-try>div{min-width:0}
  .rp-sk{height:14px;background:var(--rp-glass)}
  .rp-focus{margin:0;font-size:32px;font-weight:800;line-height:1.3;letter-spacing:-.01em;word-break:keep-all}
  .btn.rp-done{align-self:flex-start;margin-top:12px;padding:14px 28px;border-radius:999px;font-size:17px;font-weight:700;color:var(--rp-base);background:var(--rp-ink)}
  .rp-hint{position:absolute;left:0;right:0;bottom:calc(14px + env(safe-area-inset-bottom));margin:0;text-align:center;font-size:12px;color:var(--rp-ink2);pointer-events:none}
  @keyframes rp-open{from{opacity:0;transform:scale(1.04)}to{opacity:1;transform:none}}
  @keyframes rp-in{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
  @keyframes rp-bar{from{transform:scaleX(0)}to{transform:scaleX(1)}}
  @keyframes rp-drift{from{transform:translate3d(-3%,-2%,0) rotate(0deg)}to{transform:translate3d(3%,2%,0) rotate(8deg)}}
  .sum-stars{flex:0 0 auto;display:inline-flex;gap:2px;line-height:0;margin-bottom:4px}
  .sum-star{position:relative;display:inline-block}
  .sum-star path{fill:var(--gray4);stroke:none}
  .sum-star-fill{position:absolute;inset:0 auto 0 0;overflow:hidden}
  .sum-star-fill path{fill:currentColor}

  .ta{width:100%;resize:none;border:none;outline:none;background:transparent;font-size:17px;line-height:1.4;padding:0}
  .btn.filled:disabled{opacity:.35}

  /* 아래 탭 막대 */
  /* 아래 탭 막대 — 홈 인디케이터 위에 떠 있는 유리 캡슐, 선택한 탭은 안쪽 알약으로 */
  .tabbar{position:fixed;left:50%;transform:translateX(-50%);bottom:max(14px,env(safe-area-inset-bottom));z-index:30;display:flex;gap:4px;padding:5px;
    width:min(330px,calc(100% - 48px));border-radius:999px;background:var(--glass);-webkit-backdrop-filter:saturate(180%) blur(24px);backdrop-filter:saturate(180%) blur(24px);
    box-shadow:0 8px 30px rgba(0,0,0,.12),inset 0 0 0 .5px var(--glass-edge)}
  .tab{flex:1;display:flex;flex-direction:column;align-items:center;gap:1px;color:var(--label);font-size:11px;font-weight:600;letter-spacing:0;padding:7px 0 6px;border-radius:999px;transition:background .2s,color .2s}
  .tab.on{color:var(--blue);background:var(--fill2)}

  .sheet{position:fixed;inset:0;z-index:90;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;background:var(--bg)}
  .btn.tag{cursor:pointer}
  .pop-scrim{position:fixed;inset:0;z-index:95}
  .pop{position:fixed;z-index:96;min-width:170px;padding:6px 0;background:var(--bar);-webkit-backdrop-filter:blur(30px);backdrop-filter:blur(30px);
    border-radius:20px;box-shadow:0 10px 40px rgba(0,0,0,.18)}
  .btn.pop-row{display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;min-height:44px;padding:0 16px;font-size:17px;color:var(--label)}
  .btn.pop-row:active{background:var(--fill2)}
  .btn.prio-blank{flex:0 0 auto;width:40px;height:24px;border-radius:5px}   /* 우선순위가 없을 때: 글자 없이 같은 자리를 눌러 정함 */
  .btn.prio-blank:active{background:var(--fill2)}
  .pop-count{color:var(--label2);font-size:15px}
  .btn.pop-row:disabled{opacity:.4}
  a.btn.pop-row{text-decoration:none}
  .btn.pop-row.danger{color:var(--red)}
  .btn.pop-row+.btn.pop-row.danger{box-shadow:inset 0 .5px 0 var(--sep)}
  .btn.more{flex:0 0 auto;color:var(--label3);width:30px;height:30px;display:flex;align-items:center;justify-content:center;margin-right:-6px}
  .pop{overflow-y:auto;overscroll-behavior:contain}
  .btn.pop-guide-btn{display:flex;align-items:center;gap:4px;width:100%;padding:10px 16px 8px;font-size:13px;color:var(--label2);box-shadow:inset 0 .5px 0 var(--sep)}
  .btn.pop-guide-btn svg{transition:transform .2s}
  .btn.pop-guide-btn[aria-expanded="true"] svg{transform:rotate(90deg)}
  .pop-guide{padding:2px 16px 10px}
  .pg-row{padding:8px 0}
  .pg-row+.pg-row{border-top:.5px solid var(--sep)}
  .pg-line{font-size:15px;margin-top:6px}
  .pg-ask{font-size:13px;color:var(--label2);margin-top:2px}
  .pg-foot{font-size:12px;color:var(--label2);margin:6px 0 0;line-height:1.4}
  .pop-check{color:var(--blue);font-weight:600;width:14px}
  .sum-ok{align-self:center;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:11px;background:var(--green);margin-left:6px}
  .pbar{flex:1;height:6px;border-radius:3px;background:var(--fill);overflow:hidden;margin:0 4px}
  .pbar>span{display:block;height:100%;border-radius:3px;background:var(--blue)}
  .pbar>span.full{background:var(--green)}
  .ta.rich{position:relative;outline:none;white-space:pre-wrap;word-break:break-word;cursor:text;-webkit-user-modify:read-write}
  /* 플레이스홀더는 글 흐름 밖에 겹쳐 그림 — 줄 안에 자리를 차지하면 빈 칸을 눌렀을 때 커서가 플레이스홀더 끝에 놓였다가
     첫 글자를 치는 순간 맨 앞으로 튐(한글 조합 중 버벅임) */
  .ta.rich[data-empty]::before{content:attr(data-placeholder);color:var(--label3);pointer-events:none;
    position:absolute;left:0;top:0;right:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .ta.rich b,.ta.rich strong,.lprob strong,.ltry strong{font-weight:700}
  .lcard{background:var(--cell);border-radius:26px;margin-top:12px;overflow:hidden}
  .lfield{padding:11px 18px 12px}
  .lfield+.lfield{border-top:.5px solid var(--sep);margin-left:18px;padding-left:0}
  .lfield-head{display:flex;justify-content:space-between;align-items:center;min-height:20px;margin-bottom:2px}
  .lfield-label{font-size:13px;font-weight:600;letter-spacing:0;color:var(--label2)}
  .lsug{margin-top:12px;padding:12px 14px;border-radius:16px;background:rgba(var(--blue-rgb),.08)}
  .lsug-label{font-size:12px;font-weight:600;color:var(--blue)}
  .lsug-text{font-size:16px;line-height:1.4;margin-top:3px}
  .btn.ladd{display:flex;align-items:center;gap:12px;min-height:44px;margin-top:6px;padding:0 18px;color:var(--blue);font-size:17px}
  .btn.ladd:active{opacity:.5}
  .lfield-head .btn.line-x{margin:-4px -6px -4px 0}
  .lprob{font-size:15px;color:var(--label2)}
  .ltry{display:flex;gap:8px;margin-top:8px;padding:10px 12px;border-radius:12px;background:var(--fill2);font-size:17px;line-height:1.4;color:var(--label)}
  .ltry.solo{margin-top:0}
  .ltry-ico{flex:0 0 auto;margin-top:4px;color:var(--label3)}
  .lbullets{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
  .lbullets li{position:relative;padding-left:14px}
  .lbullets li::before{content:"•";position:absolute;left:0;color:var(--label2)}
  .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
  .ta.line{min-height:24px;line-height:1.45;overflow:hidden}
  .btn.line-x{color:var(--gray2);font-size:20px;line-height:1;width:26px;height:26px;border-radius:13px;flex:0 0 auto;margin-top:-1px}
  .btn.line-x:hover{background:var(--fill2)}
  .btn.pill{font-size:15px;font-weight:600;padding:7px 14px;border-radius:999px;background:var(--fill2);color:var(--label)}
  .btn.pill.blue{background:var(--blue);color:#fff}
  .toast{position:fixed;left:50%;bottom:calc(88px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:100;max-width:min(92vw,420px);
    background:rgba(30,30,32,.92);color:#fff;border-radius:999px;padding:12px 16px;font-size:15px;line-height:1.4;-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px)}
  .sk{border-radius:6px;background:var(--fill);animation:sk 1.4s ease-in-out infinite}
  @keyframes sk{0%,100%{opacity:1}50%{opacity:.5}}
  .fade{animation:fade .2s ease}
  @keyframes fade{from{opacity:0}to{opacity:1}}
  .sheet.push{animation:push .28s cubic-bezier(.2,.8,.2,1)}
  /* 주간 회고 — 맨 위 참고 타일(가로로), 항목 카드 머리의 별, 참고 모달(바텀 시트 + 세그먼트) */
  .ref-row{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:10px -16px 0;padding:0 16px 2px}
  .ref-row::-webkit-scrollbar{display:none}
  .btn.ref-tile{flex:1 1 0;min-width:60px;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:9px 9px 10px 11px;border-radius:18px;background:var(--cell);text-align:left}
  .btn.ref-tile:active{opacity:.6}
  .ref-k{font-size:12px;font-weight:500;color:var(--label2);white-space:nowrap}
  .ref-v{display:flex;align-items:center;gap:3px;font-size:17px;font-weight:600;color:var(--label);white-space:nowrap}
  .retro-avg{display:flex;align-items:center;gap:3px;font-size:15px}
  .retro-avg path{fill:var(--orange)}
  .wr-stars{display:flex;gap:0;margin:-6px -4px -6px 0}
  .ref-back{position:fixed;inset:0;z-index:95;background:rgba(0,0,0,.32);display:flex;align-items:flex-end;justify-content:center;animation:fade .2s}
  .ref-sheet{width:100%;max-width:600px;height:76vh;height:76dvh;background:var(--bg);border-radius:26px 26px 0 0;display:flex;flex-direction:column;
    box-shadow:0 -4px 24px rgba(0,0,0,.12),inset 0 .5px 0 var(--sep);animation:ref-up .3s cubic-bezier(.2,.8,.2,1);transition:transform .2s}
  @keyframes ref-up{from{transform:translateY(100%)}}
  .ref-head{padding:6px 16px 8px;touch-action:none}
  .ref-grip{display:block;width:36px;height:5px;border-radius:3px;background:var(--gray3);margin:0 auto 10px}
  .ref-head-row{display:flex;align-items:center;gap:10px}
  .seg{flex:1;display:flex;background:var(--fill);border-radius:10px;padding:2px;min-width:0}
  .btn.seg-b{flex:1;min-width:0;height:30px;border-radius:8px;font-size:13px;font-weight:500;color:var(--label);white-space:nowrap}
  .btn.seg-b.on{background:var(--cell);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.12)}
  .btn.ref-x{flex:0 0 auto;width:30px;height:30px;border-radius:15px;background:var(--fill);color:var(--label2);display:flex;align-items:center;justify-content:center}
  .ref-body{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:0 16px calc(24px + env(safe-area-inset-bottom))}
  @media(prefers-reduced-motion:reduce){.ref-back,.ref-sheet{animation:none}}
  /* 지난주의 내가 보낸 메시지 — 오늘 탭 맨 아래 작은 버튼 + 높이가 내용만큼인 바텀 시트 */
  .msg-entry-wrap{display:flex;justify-content:center;margin-top:28px}
  .btn.msg-entry{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 14px;border-radius:16px;background:var(--fill2);color:var(--label2);font-size:13px;font-weight:500}
  .btn.msg-entry:active{opacity:.6}
  .ref-sheet.msg-sheet{height:auto;max-height:76vh;max-height:76dvh;padding:16px 20px calc(28px + env(safe-area-inset-bottom));overflow-y:auto}
  .msg-head{display:flex;justify-content:space-between;align-items:center}
  .msg-k{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--purple)}
  .msg-title{font-size:22px;font-weight:700;margin:10px 0 0}
  .msg-body{margin-top:12px;font-size:17px;line-height:1.5;background:var(--cell);border-radius:18px;padding:14px 16px}
  @keyframes push{from{transform:translateX(24%);opacity:.6}}
  @media(prefers-reduced-motion:reduce){.sheet.push{animation:none}.fade,.sk,.cbox.on svg,.frog-pop,.rp,.rp-bg,.rp-in,.rp-bars>span.on::after{animation:none}.navbar,.nav-title,.disclosure{transition:none}}
`;
