import {
  cardsFromDay, cardsForRead, unenroll, normalize, loadState, saveState, enroll, dueCards, doneToday, grade, exportState,
  importState, videoSearchUrl, DAILY_LIMIT,
} from "./review.js";

const REVIEW_LIMIT = 5;
const $ = (sel, root = document) => root.querySelector(sel);

const storage = (() => {
  try {
    const s = window.localStorage;
    s.getItem("probe");
    return s;
  } catch {
    const m = {};
    return { getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); } };
  }
})();

const dayCache = new Map();
let terms = {};
let state = loadState(storage);
let queue = [];
let dayList = [];

async function getJSON(path) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

async function getDay(date) {
  if (!dayCache.has(date)) dayCache.set(date, getJSON(`data/days/${date}.json`));
  return dayCache.get(date);
}

function lookupTerm(name) {
  return terms[normalize(name)];
}

// ---------- 今日 ----------
function renderTerm(t) {
  const el = $("#term-tpl").content.firstElementChild.cloneNode(true);
  $(".name", el).textContent = t.name;
  $(".def", el).textContent = t.definition;
  return el;
}

function renderTopic(topic, day) {
  const date = day.date;
  const el = $("#topic-tpl").content.firstElementChild.cloneNode(true);
  $(".field", el).textContent = topic.field;
  $(".title", el).textContent = topic.title;
  $(".question", el).textContent = topic.question;
  const photo = $(".photo", el);
  if (topic.image_url && /^https?:\/\//.test(topic.image_url)) {
    photo.addEventListener("load", () => { photo.hidden = false; });
    photo.addEventListener("error", () => { photo.remove(); });
    photo.src = topic.image_url;
  }
  const summary = $(".summary", el);
  for (const line of topic.summary) {
    const li = document.createElement("li");
    li.textContent = line;
    summary.append(li);
  }
  $(".mechanism", el).textContent = topic.mechanism;
  const flow = $(".flow", el);
  for (const step of topic.flow || []) {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.className = "step-label";
    label.textContent = step.label;
    const detail = document.createElement("span");
    detail.className = "step-detail";
    detail.textContent = step.detail;
    li.append(label, detail);
    flow.append(li);
  }
  flow.hidden = !flow.children.length;
  $(".video", el).href = videoSearchUrl(topic);

  const termBox = $(".terms", el);
  const defBox = $(".term-def", el);
  for (const name of topic.terms) {
    const entry = lookupTerm(name);
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.textContent = name;
    if (entry && entry.first_seen < date) {
      const badge = document.createElement("span");
      badge.className = "known";
      badge.textContent = "既習";
      chip.append(badge);
    }
    chip.addEventListener("click", () => {
      defBox.hidden = false;
      defBox.textContent = entry ? `${entry.name}：${entry.definition}` : `${name}：（辞書に未登録）`;
    });
    termBox.append(chip);
  }

  const conns = $(".connections", el);
  for (const c of topic.connections) {
    const li = document.createElement("li");
    li.textContent = `${c.target} — ${c.note}`;
    conns.append(li);
  }
  if (!topic.connections.length) $(".connections-wrap", el).hidden = true;

  const hook = $(".hook", el);
  hook.textContent = topic.hook;
  if (!topic.hook) hook.hidden = true;

  const src = $(".source", el);
  src.href = topic.source_url;
  src.textContent = `出典：${topic.source_title}`;

  $(".reveal", el).addEventListener("click", (e) => {
    $(".answer", el).hidden = false;
    e.currentTarget.hidden = true;
    // Only what has been read goes into the review queue.
    state = enroll(state, cardsForRead(day, topic.id), new Date());
    saveState(storage, state);
    updateBadge();
  });
  return el;
}

function renderToday(day) {
  const view = $("#view-today");
  view.replaceChildren();
  $("#date").textContent = day.date;
  if (day.new_terms.length) {
    const h = document.createElement("h2");
    h.textContent = "今日の基礎用語";
    view.append(h, ...day.new_terms.map(renderTerm));
  }
  const h = document.createElement("h2");
  h.textContent = "今日の話題";
  view.append(h, ...day.topics.map((t) => renderTopic(t, day)));
}

// ---------- 復習 ----------
async function cardContent(id) {
  if (id.startsWith("term:")) {
    const entry = lookupTerm(id.slice(5));
    return { label: "基礎用語", front: entry ? entry.name : id.slice(5), back: entry ? entry.definition : "（辞書に未登録）" };
  }
  const topicId = id.slice(6);
  const date = topicId.slice(0, 10);
  try {
    const day = await getDay(date);
    const card = cardsFromDay(day).find((c) => c.id === id);
    const topic = day.topics.find((t) => t.id === topicId);
    if (card) return { label: topic.title, front: card.front, back: card.back };
  } catch { /* fall through */ }
  return { label: "話題", front: topicId, back: "（データが見つかりません）" };
}

function updateBadge() {
  const n = dueCards(state, new Date(), Infinity).length;
  const badge = $("#due-badge");
  badge.hidden = n === 0;
  badge.textContent = String(n);
}

function startReview() {
  queue = dueCards(state, new Date(), REVIEW_LIMIT);
  showNext(queue.length);
}

async function showNext(total) {
  const view = $("#view-review");
  view.replaceChildren();
  if (!queue.length) {
    const done = document.createElement("div");
    done.className = "card progress";
    const p = document.createElement("p");
    const capped = doneToday(state, new Date()) >= DAILY_LIMIT;
    p.textContent = capped ? `今日の復習は完了！（1日${DAILY_LIMIT}問まで。残りは明日以降に回します）`
      : total ? "今日の復習は完了！" : "今は復習するカードがありません。話題の「答えを見る」を開くと復習に入ります。";
    done.append(p);
    if (dueCards(state, new Date(), 1).length) {
      const more = document.createElement("button");
      more.className = "btn secondary";
      more.textContent = "もう少しやる";
      more.addEventListener("click", startReview);
      done.append(more);
    }
    view.append(done);
    return;
  }
  const id = queue[0];
  const c = await cardContent(id);
  const card = document.createElement("article");
  card.className = "card";
  const progress = document.createElement("div");
  progress.className = "label";
  progress.textContent = `${total - queue.length + 1} / ${total} ・ ${c.label}`;
  const front = document.createElement("p");
  front.className = "review-front";
  front.textContent = c.front;
  const reveal = document.createElement("button");
  reveal.className = "btn";
  reveal.textContent = "答えを見る";
  const back = document.createElement("div");
  back.className = "review-back";
  back.textContent = c.back;
  back.hidden = true;
  const grades = document.createElement("div");
  grades.className = "grades";
  grades.hidden = true;
  [["もう一度", 1], ["難しい", 2], ["できた", 3], ["簡単", 4]].forEach(([label, rating]) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.addEventListener("click", () => {
      state = grade(state, id, rating, new Date());
      saveState(storage, state);
      queue.shift();
      updateBadge();
      showNext(total);
    });
    grades.append(b);
  });
  reveal.addEventListener("click", () => {
    back.hidden = false;
    grades.hidden = false;
    reveal.hidden = true;
  });
  card.append(progress, front, reveal, back, grades);
  view.append(card);
}

// ---------- 一覧（過去の話題を仕分ける） ----------
async function renderArchive() {
  const view = $("#view-archive");
  const days = await Promise.all(dayList.map((d) => getDay(d).catch(() => null)));
  const items = [];
  let unread = 0;
  for (const day of days.filter(Boolean)) {
    const h = document.createElement("h2");
    h.className = "archive-day";
    h.textContent = day.date;
    items.push(h);
    for (const topic of day.topics) {
      const el = archiveItem(day, topic);
      if (!state.cards[`topic:${topic.id}`]) unread += 1;
      items.push(el);
    }
  }
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent = `未読 ${unread} 件。読んだ話題は「読んだ」で復習に入ります。まだの話題は「読む」で開けます（「答えを見る」を押すと復習に入ります）。`;
  view.replaceChildren(note, ...items);
}

function archiveItem(day, topic) {
  const wrap = document.createElement("div");
  const row = document.createElement("article");
  row.className = "card archive-item";
  const info = document.createElement("div");
  info.className = "info";
  const label = document.createElement("div");
  label.className = "label";
  label.textContent = topic.field;
  const title = document.createElement("h3");
  title.textContent = topic.title;
  const status = document.createElement("span");
  const actions = document.createElement("div");
  actions.className = "actions";
  info.append(label, title, status);
  row.append(info, actions);
  const open = document.createElement("div");
  open.className = "archive-open";
  wrap.append(row, open);

  const btn = (text, primary, onClick) => {
    const b = document.createElement("button");
    b.textContent = text;
    if (primary) b.className = "primary";
    b.addEventListener("click", onClick);
    return b;
  };
  const refresh = () => {
    const card = state.cards[`topic:${topic.id}`];
    status.className = card ? "status" : "status unread";
    status.textContent = card ? "復習中" : "未読";
    const list = [];
    if (!card) {
      list.push(btn("読んだ", true, () => {
        state = enroll(state, cardsForRead(day, topic.id), new Date());
        saveState(storage, state);
        updateBadge();
        refresh();
      }));
    } else if (card.reps === 0) {
      list.push(btn("取り消す", false, () => {
        state = unenroll(state, cardsForRead(day, topic.id));
        saveState(storage, state);
        updateBadge();
        refresh();
      }));
    }
    list.push(btn(open.childElementCount ? "閉じる" : "読む", false, () => {
      if (open.childElementCount) open.replaceChildren();
      else {
        const t = renderTopic(topic, day);
        $(".reveal", t).addEventListener("click", refresh);
        open.append(t);
      }
      refresh();
    }));
    actions.replaceChildren(...list);
  };
  refresh();
  return wrap;
}

// ---------- 設定 ----------
function setupSettings() {
  const msg = $("#settings-msg");
  $("#export").addEventListener("click", () => {
    $("#backup").value = exportState(state);
    msg.textContent = "上の文字列をコピーして保存してください。";
  });
  $("#import").addEventListener("click", () => {
    try {
      state = importState($("#backup").value);
      saveState(storage, state);
      updateBadge();
      msg.textContent = "インポートしました。";
    } catch (e) {
      msg.textContent = `インポートできませんでした：${e.message}`;
    }
  });
}

// ---------- タブ ----------
const TITLES = { today: "今日", review: "復習", archive: "一覧", settings: "設定" };
function show(view) {
  for (const b of document.querySelectorAll(".tabs button")) b.classList.toggle("active", b.dataset.view === view);
  for (const v of Object.keys(TITLES)) $(`#view-${v}`).hidden = v !== view;
  $("#heading").textContent = TITLES[view];
  $("#date").hidden = view !== "today";
  if (view === "review") startReview();
  if (view === "archive") renderArchive();
}

async function init() {
  setupSettings();
  for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => show(b.dataset.view));
  try {
    const [index, termData] = await Promise.all([getJSON("data/index.json"), getJSON("data/terms.json")]);
    terms = termData;
    if (!index.days.length) throw new Error("まだデータがありません");
    dayList = index.days;
    saveState(storage, state); // persist the v1 -> v2 migration
    renderToday(await getDay(index.days[0]));
    updateBadge();
  } catch (e) {
    const p = document.createElement("p");
    p.className = "card";
    p.textContent = `データを読み込めませんでした：${e.message}`;
    $("#view-today").replaceChildren(p);
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}

init();
