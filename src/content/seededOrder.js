// Deterministic ordering for authored exercises. The same lesson always shows
// the same order (saved answers stay valid), yet the correct option and the
// word order of a sentence no longer follow a pattern a learner can exploit.

/** @param {string} text */
export function seedFrom(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** @param {number} seed */
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @template T @param {readonly T[]} items @param {string} key @returns {T[]} */
export function seededShuffle(items, key) {
  const random = generator(seedFrom(key));
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** The correct option lands on a seeded position; the others keep a seeded order.
 * @param {readonly string[]} options @param {number} answer @param {string} key */
export function placeAnswer(options, answer, key) {
  const correct = options[answer];
  const others = seededShuffle(options.filter((_, index) => index !== answer), key + ':others');
  const position = seedFrom(key + ':position') % options.length;
  others.splice(position, 0, correct);
  return {options: others, answer: position};
}

const sameOrder = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);
const rotations = (answer) => answer.map((_, shift) => [...answer.slice(shift), ...answer.slice(0, shift)]);

/** Scrambles the words of a sentence so the result is neither the sentence
 * itself nor a simple rotation of it, whenever the sentence allows that.
 * @param {readonly string[]} answer @param {string} key @returns {string[]} */
export function scrambleWords(answer, key) {
  if (answer.length < 2) return [...answer];
  const avoid = answer.length > 3 ? rotations(answer) : [answer];
  for (let attempt = 0; attempt < 24; attempt++) {
    const words = seededShuffle(answer, key + ':' + attempt);
    if (!avoid.some(order => sameOrder(order, words))) return words;
  }
  return [...answer.slice(1), answer[0]];
}

/** True when the words are only the answer moved by a fixed offset. */
export function isTrivialOrder(words, answer) {
  return answer.length > 1 && rotations(answer).some(order => sameOrder(order, words));
}
