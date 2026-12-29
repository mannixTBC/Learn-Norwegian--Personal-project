'use strict';
// The model proposes one correction as {original, corrected, explanation, goalIds}.
// Everything shown to the learner is checked here against what they actually said.
const words = (text) => [...String(text || '').normalize('NFC').matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
  .map((match) => ({ text: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length }));
const fold = (word) => word.normalize('NFD').replace(/\p{M}/gu, '');

// Word positions of a fragment inside the message, or null. Case, punctuation
// and missing accents may differ, because speech and phone keyboards lose them.
function locate(message, fragment) {
  const source = words(message);
  const part = words(fragment);
  if (!part.length) return null;
  for (let from = 0; from + part.length <= source.length; from += 1) {
    if (part.every((word, index) => fold(source[from + index].text) === fold(word.text))) return { from, to: from + part.length, source };
  }
  return null;
}

// The words that differ, as a range inside the original. Its ends never include
// words shared by both versions, so a whole quoted sentence stays precise.
function changedRange(original, corrected) {
  let start = 0;
  while (start < original.length && start < corrected.length && original[start].text === corrected[start].text) start += 1;
  let tail = 0;
  while (tail < original.length - start && tail < corrected.length - start
    && original[original.length - 1 - tail].text === corrected[corrected.length - 1 - tail].text) tail += 1;
  const end = original.length - tail;
  if (start === end && start === corrected.length - tail) return null;
  // A missing word has no position of its own: it concerns its neighbours.
  const place = start === end ? { from: Math.max(0, start - 1), to: Math.min(original.length, end + 1) } : { from: start, to: end };
  return { ...place, forms: new Set([...original.slice(start, end), ...corrected.slice(start, corrected.length - tail)].map((word) => word.text)) };
}

const samePrefix = (left, right) => {
  const a = fold(left);
  const b = fold(right);
  const length = Math.min(3, a.length, b.length);
  return length >= 2 && a.slice(0, length) === b.slice(0, length);
};
// A quoted rule or an example about something else is not a corrected version.
const isVersionOf = (original, corrected) => corrected.length <= original.length * 2 + 3
  && (original.length === 1 || original.some((left) => corrected.some((right) => left.text === right.text || samePrefix(left.text, right.text))));

// "X → Y" only repeats what is already on screen; an explanation adds words of its own.
const reasonOf = (explanation, original, corrected) => {
  const text = String(explanation || '').replace(/\s+/g, ' ').trim().slice(0, 350);
  const known = new Set([...original, ...corrected].map((word) => word.text));
  return words(text).filter((word) => !known.has(word.text)).length >= 3 ? text : '';
};

const spelling = (list) => list.map((word) => word.text.normalize('NFD').replace(/[\u0300-\u0302]/g, '').normalize('NFC')).join(' ');

function correctionFor(proposal, message, sensitive) {
  if (!proposal || typeof proposal.original !== 'string' || typeof proposal.corrected !== 'string') return null;
  // Lengths and positions are measured on the same normalized text.
  const said = message.normalize('NFC');
  const place = locate(said, proposal.original);
  const corrected = proposal.corrected.normalize('NFC').trim();
  if (!place || !corrected || corrected.length > 180) return null;
  const original = said.slice(place.source[place.from].start, place.source[place.to - 1].end);
  const before = place.source.slice(place.from, place.to);
  const after = words(corrected);
  const changed = after.length ? changedRange(before, after) : null;
  // A missing accent is a keyboard matter; an umlaut or a ring is another letter.
  if (spelling(before) === spelling(after)) return null;
  if (!changed || original.length > 180 || sensitive(original) || sensitive(corrected) || !isVersionOf(before, after)) return null;
  return {
    note: { original, corrected, explanation: reasonOf(proposal.explanation, before, after) },
    changed: { from: place.from + changed.from, to: place.from + changed.to },
    forms: changed.forms,
    goalIds: Array.isArray(proposal.goalIds) ? proposal.goalIds : [],
  };
}

// Forms a goal names in quotation marks, for example: Place „ikke” after the verb.
const namedForms = (label) => [...String(label).matchAll(/[«„“"]([^»”“"]+)[»”“"]/gu)].flatMap((match) => words(match[1]).map((word) => word.text));

// A goal about a form is not shown by the very words that got that form wrong.
// The model names the goals; a form quoted in the goal itself is the backstop.
const concernsGoal = (correction, goal) => correction.goalIds.includes(goal.id) || namedForms(goal.label).some((form) => correction.forms.has(form));
function spoilsGoal(correction, goal, quote, message) {
  if (!correction || !concernsGoal(correction, goal)) return false;
  const place = locate(message.normalize('NFC'), quote);
  return !!place && place.from < correction.changed.to && correction.changed.from < place.to;
}

module.exports = { correctionFor, concernsGoal, spoilsGoal, locate, words };
