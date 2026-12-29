import {practicalConversations as previous} from './practicalCatalog20261118.mjs';
import {editorial} from './practicalEditorial.mjs';
import {expandedPracticalConversations} from './practicalExpansion.mjs';
import {batch60Conversations} from './practicalBatch60.mjs';
import {life1Conversations,life2Conversations} from './practicalLife1.mjs';
import {reviseScenario} from './practicalRevision.mjs';
import {reviseAgain} from './practicalComplications.mjs';
const levels=['A1','A2','B1','B2','C1','C2'];
const topics=['travel','appointments','travel','work','community','argumentation'];
const paths=[['transport','studies'],['office','studies','family'],['hospitality','family'],['office'],['studies','family'],['office','studies']];
const alternatives=[
 [
  'One single ticket to the city centre for today costs 4 euros. Initially ask whether the learner wants a return ticket; after clarification offer the correct single ticket. Accept short beginner phrases. Never mark a return ticket as the requested single ticket.',
  'One single ticket to the city centre for today costs 3 euros. Initially repeat the quantity as two tickets and ask for confirmation. When corrected, offer one ticket and ask for confirmation. Do not repeat the misunderstanding after the learner corrects it.',
 ],[
  'The original meeting is Tuesday. Available alternatives: Wednesday at 09:00 or Thursday at 16:00. Offer only these slots. Do not introduce a third day.',
  'The original meeting is Tuesday. Available alternatives: Wednesday at 11:00 or Thursday at 15:00. Ask which part of the week suits the learner, then offer these slots. Do not add a new objective.',
 ],[
  'The museum costs 75 euros for two including transport. The nature park costs 65 euros for two including transport. Both are open and reachable today. Weather is unknown. Invite a comparison before agreeing.',
  'The museum costs 50 euros for two including transport. The nature park costs 70 euros for two including transport. Both are open and reachable today. Weather is unknown. Do not assume the cheaper choice is automatically better.',
 ],[
  'The manager can approve a four-week trial of two remote days weekly. Tuesday meetings require attendance. Initially prefer Monday and Wednesday for predictability, but negotiate other days except Tuesday if coordination is addressed. No permanent change is approved.',
  'The manager can approve a four-week trial of two remote days weekly. Tuesday meetings require attendance. Initially prefer flexible days notified at the start of each week. Accept fixed days if justified and coordinated. No permanent change is approved.',
 ],[
  'Quiet study and community access are both responsibilities. A quiet zone plus scheduled activities can be trialled for six weeks. Initially raise the concern that daytime-only activities exclude working visitors. Seek a reversible arrangement and feedback from both groups. No statistics or budget figures are available.',
  'Quiet study and community access are both responsibilities. A quiet zone plus scheduled activities can be trialled for two weeks. Initially raise the concern that scheduled activities could make quiet study unreliable. Seek a reversible arrangement and feedback from both groups. No statistics or budget figures are available.',
 ],[
  'The only verified statement is: We may revise access arrangements after consultation. One group interprets this as a promised restriction; another as a promised expansion. Neither is confirmed. Initially present the restriction interpretation as a concern, not a fact; accept a fair reformulation. Consultation has not happened and no decision or intent is known.',
  'The only verified statement is: We may revise access arrangements after consultation. One group interprets this as a promised restriction; another as a promised expansion. Neither is confirmed. Initially present the expansion interpretation as a hope, not a fact; accept a fair reformulation. Consultation has not happened and no decision or intent is known.',
 ],
];
const earlierConversations=[...previous.map(base=>{
 const i=levels.indexOf(base.level);
 return {...base,version:2,topics:[topics[i]],paths:paths[i],artworkId:['bus-ticket','general-hair-appointment','transport-introduction','general-introduction','general-introduction','general-introduction'][i],
  variants:[base.variants[0],...alternatives[i].map((text,n)=>({id:n===0?'alternative':'clarification',opening:base.variants[0].opening,facts:[{id:'constraints',audience:'partner',text}]}))].map((v,n)=>({...v,challenge:n})),
  locales:Object.fromEntries(Object.entries(base.locales).map(([language,locale])=>{
   const e=editorial[language];return [language,{...locale,learnerRole:e.roles[i][0],partnerRole:e.roles[i][1],
    criteria:Object.fromEntries(e.goals[i].map((label,n)=>['goal-'+(n+1),label])),
    variantTitles:Object.fromEntries(['reference','alternative','clarification'].map((id,n)=>[id,e.variants[n]]))}];
  }))};
}),...expandedPracticalConversations,...batch60Conversations];
// The revised catalogue is current; earlier versions stay resolvable for sessions in progress.
const firstRevision=[...earlierConversations.map(reviseScenario),...life1Conversations,...life2Conversations];
const secondRevision=firstRevision.map(reviseAgain);
const decline={
 ro:'Poți și să refuzi politicos dacă explici de ce și propui un pas realist.',
 en:'You may also politely decline with a reason and a realistic next step.',
 de:'Du kannst auch höflich absagen, einen Grund nennen und einen realistischen nächsten Schritt vorschlagen.',
 es:'También puedes rechazar la propuesta con educación, explicar por qué y proponer un paso viable.',
 pl:'Możesz też grzecznie odmówić, podać powód i zaproponować realny kolejny krok.',
 lt:'Taip pat gali mandagiai atsisakyti, paaiškinti kodėl ir pasiūlyti realų tolesnį žingsnį.',
 uk:'Можна також ввічливо відмовитися, пояснити причину й запропонувати реальний наступний крок.',
 ar:'يمكنك أيضًا أن ترفض بأدب وتوضح السبب وتقترح خطوة تالية واقعية.',
};
// As the client, Nora knows what she wants; what the team can deliver is the learner's part.
const clientScope={
 reference:'You want all three features by Friday. Search is essential for your daily work; the redesign is only desirable and the export can wait, but say so only when the learner asks about your priorities. Initially insist on all three. Accept one feature by Friday if the learner explains the limit. Accept a Monday review to plan the deferred work; no further delivery date is confirmed.',
 complication:'You want all three features by Friday. You first claim the visual redesign is essential because of a board meeting. When the learner asks what users need, admit that search is essential for daily work and that the board only needs a written description of the redesign plan. Accept search by Friday and the export later. Accept a Monday review to plan the deferred work; no further delivery date is confirmed.',
};
const asClient=v=>({...v,facts:v.facts.map(f=>({...f,text:clientScope[v.id]+(f.text.match(/ Address the learner (?:in)?formally with .+ throughout\.$/)?.[0]||'')}))});
function decisions(s){
 const reversed=['v2-client-scope','v2-cleaning-scope'].includes(s.familyId);
 const choice=['v2-shift-swap','v2-hotel-booking-change','v2-desk-pickup','v2-repair-visit-access'].includes(s.familyId);
 if(!choice&&!reversed)return s;
 const last=s.criteria.at(-1).id;
 return {...s,version:s.version+1,...(reversed?{interaction:'reversed'}:{}),...(s.familyId==='v2-client-scope'?{variants:s.variants.map(asClient)}:{}),
   ...(choice?{criteria:s.criteria.map(c=>c.id===last?{...c,meaning:c.meaning+' Alternatively, politely decline an actual offer with a reason and a feasible next step. No agreement is required for this resolution.'}:c),
    locales:Object.fromEntries(Object.entries(s.locales).map(([lang,l])=>[lang,{...l,
      criteria:{...l.criteria,[last]:l.criteria[last]+' '+decline[lang]}}]))}:{})};
}
export const practicalConversations=secondRevision.map(decisions);
export const previousPracticalConversations=[...previous,...earlierConversations,...firstRevision.filter(s=>!secondRevision.includes(s)),...secondRevision.filter(s=>!practicalConversations.includes(s))];
