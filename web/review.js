// Review scheduling (FSRS). DOM-independent so it can be tested with node --test.
import { fsrs, createEmptyCard, TypeConvert } from "./vendor/ts-fsrs.mjs";

export const KEY = "tech-trivia-review-v1";
// enable_short_term: false — no same-day "learning steps", so a graded card never
//   comes back minutes later (that made the queue grow the more you reviewed).
// enable_fuzz: true — spreads due dates by a day or so to stop cards piling up on the same day.
// request_retention 0.85 — slightly longer intervals to keep the daily load small.
const scheduler = fsrs({ enable_short_term: false, enable_fuzz: true, request_retention: 0.85 });
export const DAILY_LIMIT = 10;
const empty = () => ({ version: 2, cards: {}, doneByDay: {} });

// Must match normalize_term() in generator/store.py.
export const normalize = (s) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

export function cardsFromDay(day) {
  const terms = (day.new_terms || []).map((t) => ({
    id: `term:${normalize(t.name)}`, kind: "term", front: t.name, back: t.definition,
  }));
  const topics = (day.topics || []).map((t) => ({
    id: `topic:${t.id}`, kind: "topic", front: t.question,
    back: [...t.summary, "", t.mechanism].join("\n"),
  }));
  return [...topics, ...terms];
}

function isState(s) {
  return s && typeof s === "object" && (s.version === 1 || s.version === 2) && s.cards && typeof s.cards === "object";
}

// v1 enrolled every card of the last 30 days whether it was read or not.
// Drop the never-reviewed ones; they come back when the topic is actually read.
function migrate(s) {
  if (s.version === 2) return { ...s, doneByDay: s.doneByDay || {} };
  const cards = Object.fromEntries(Object.entries(s.cards).filter(([, c]) => c.reps > 0));
  return { version: 2, cards, doneByDay: {} };
}

export function loadState(storage) {
  try {
    const s = JSON.parse(storage.getItem(KEY));
    return isState(s) ? migrate(s) : empty();
  } catch {
    return empty();
  }
}

export function saveState(storage, state) {
  try {
    storage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable: keep working in memory */
  }
}

const localDate = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Cards to add when a topic has been read: the topic itself and the day's new
// terms it uses. New terms that no topic uses go along with any topic of the day.
export function cardsForRead(day, topicId) {
  const topic = (day.topics || []).find((t) => t.id === topicId);
  if (!topic) return [];
  const used = new Set((day.topics || []).flatMap((t) => t.terms || []).map(normalize));
  const mine = new Set((topic.terms || []).map(normalize));
  return cardsFromDay(day).filter((c) =>
    c.id === `topic:${topicId}` ||
    (c.kind === "term" && (mine.has(normalize(c.front)) || !used.has(normalize(c.front)))));
}

export function enroll(state, cards, now) {
  const next = { ...state, cards: { ...state.cards } };
  for (const c of cards) {
    if (!next.cards[c.id]) next.cards[c.id] = JSON.parse(JSON.stringify(createEmptyCard(now)));
  }
  return next;
}

// Undo a "read" mark: removes only cards that have never been reviewed.
export function unenroll(state, cards) {
  const next = { ...state, cards: { ...state.cards } };
  for (const c of cards) if (next.cards[c.id]?.reps === 0) delete next.cards[c.id];
  return next;
}

export const doneToday = (state, now) => state.doneByDay?.[localDate(now)] ?? 0;

// Due cards, oldest first, capped by what is left of today's DAILY_LIMIT.
// Anything over the cap simply waits for another day.
export function dueCards(state, now, limit = 5) {
  const left = Math.max(0, DAILY_LIMIT - doneToday(state, now));
  return Object.entries(state.cards)
    .filter(([, c]) => new Date(c.due) <= now)
    .sort(([, a], [, b]) => new Date(a.due) - new Date(b.due))
    .slice(0, Math.min(limit, left))
    .map(([id]) => id);
}

export function grade(state, id, rating, now) {
  const card = TypeConvert.card(state.cards[id]);
  const { card: updated } = scheduler.next(card, now, rating);
  const today = localDate(now);
  return {
    ...state,
    cards: { ...state.cards, [id]: JSON.parse(JSON.stringify(updated)) },
    doneByDay: { [today]: doneToday(state, now) + 1 },
  };
}

export function exportState(state) {
  return JSON.stringify(state);
}

export function importState(text) {
  const s = JSON.parse(text);
  if (!isState(s)) throw new Error("復習データの形式が正しくありません");
  return migrate(s);
}

export function videoSearchUrl(topic) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(topic.video_query || topic.title)}`;
}
