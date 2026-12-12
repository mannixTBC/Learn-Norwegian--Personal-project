// Fresh V2 definitions only. No legacy memory, progress or user profiles.
import {learningLanguages,supportedPair,greetings,freeOpenings,freeLocales} from './languages.mjs';
// More complex openers invite reasons and trade-offs without changing the level.
const prompts={
 nb:['Hva har du lært i det siste, og hvordan?','Når er det verdt å ombestemme seg?'],
 de:['Was hast du zuletzt gelernt und wie?','Wann lohnt es sich, die eigene Meinung zu ändern?'],
 fr:['Qu’as-tu appris récemment et comment ?','Quand est-il utile de changer d’avis ?'],
 en:['What have you learned recently and how?','When is it worthwhile to change your mind?'],
 es:['¿Qué has aprendido últimamente y cómo?','¿Cuándo merece la pena cambiar de opinión?'],
 pt:['O que você aprendeu recentemente e como?','Quando vale a pena mudar de opinião?'],
 da:['Hvad har du lært for nylig og hvordan?','Hvornår kan det betale sig at skifte mening?'],
 it:['Che cosa hai imparato di recente e come?','Quando vale la pena cambiare idea?'],
 sv:['Vad har du lärt dig på sistone och hur?','När är det värt att ändra sig?'],
 nl:['Wat heb je onlangs geleerd en hoe?','Wanneer loont het om van mening te veranderen?'],
};
export const freeConversations = Object.keys(learningLanguages).flatMap(learningLanguage=>['A1','A2','B1','B2','C1','C2'].map(level=>({
 schemaVersion:2,id:`free-${learningLanguage==='nb'?'':learningLanguage+'-'}${level.toLowerCase()}`,familyId:'free',kind:'free',version:1,
 learningLanguage,level,maxTurns:30,states:['discussion'],initialState:'discussion',criteria:[],transitions:[],
 variants:[{id:'reference',opening:greetings[learningLanguage],openings:level.startsWith('A')?freeOpenings[learningLanguage]:[prompts[learningLanguage][level.startsWith('C')?1:0],...freeOpenings[learningLanguage]],facts:[]}],
 locales:Object.fromEntries(Object.entries(freeLocales).filter(([support])=>supportedPair(learningLanguage,support)).map(([support,[title,brief,learnerRole]])=>[support,{title,brief,learnerRole,partnerRole:'Nora',hint:brief,criteria:{}}])),
})));
