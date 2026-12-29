// Meeting a mistake again in a LATER conversation: now and then its opening question is
// one whose natural answer needs a structure the learner keeps getting wrong. What is
// carried over is a kind of mistake from a fixed list and a count, never their words.
// Within a conversation nothing is steered: asked to do so, the model also asked such
// questions after sad news or a new topic, and no rule reliably prevented it.
import {errorKinds} from './memoryPolicy.mjs';

const structures = {
  main_clause_word_order:'the word order of a main clause that begins with something other than its subject',
  past_tense:'a past form of a verb',
  perfect_auxiliary:'a past form with its auxiliary verb',
};
// A mistake made once may be a slip; it is counted but does not choose the opening.
const recurring = memory => memory?.disabled ? [] : (memory?.patterns||[]).filter(row => row.count>=2)
  .sort((a,b) => b.count-a.count||b.updatedAt-a.updatedAt);
export function openingFor(variant,memory) {
  for (const {kind} of recurring(memory)) {
    const fitting = variant.practises?.[kind];
    if (fitting?.length) return {kind,openings:fitting};
  }
}

// The kind the opening gave an occasion for, while its answer is being judged.
export const practisedKind = session => session.turnCount===0 ? session.revisited?.find(item => item.turn===-1)?.kind : undefined;
export const practisedField = {type:'string',enum:['used_right','used_wrong','not_used']};
export const practisedRule = kind => `practised: whether the latest learner message itself uses ${structures[kind]}. used_right only if it is there and correct; used_wrong if it is there with a mistake; not_used if the message does not contain it, however good it is.`;

// The kinds after one learner turn. right: a kind just used correctly on its occasion,
// counted down. An answer that merely avoids the structure proves nothing.
export function countPatterns(patterns=[],kinds,right,now) {
  const rows = new Map(patterns.map(row => [row.kind,row]));
  for (const kind of new Set(kinds)) if (errorKinds.includes(kind))
    rows.set(kind,{kind,count:Math.min(9,(rows.get(kind)?.count||0)+1),updatedAt:now});
  if (right && !kinds.includes(right) && rows.get(right)?.count)
    rows.set(right,{kind:right,count:rows.get(right).count-1,updatedAt:now});
  return [...rows.values()];
}
