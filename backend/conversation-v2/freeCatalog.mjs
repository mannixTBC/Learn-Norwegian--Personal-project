// Fresh V2 definitions only. No legacy memory, progress or user profiles.
import {learningLanguages,supportedPair,freeOpenings,freeLocales} from './languages.mjs';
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
const extra={
 nb:['Hva gjorde du i går kveld?','Hva ville gjort hverdagen enklere for deg?','Når kan taushet bli tolket som samtykke?'],
 en:['What did you do last night?','What would make your daily life easier?','When might silence be mistaken for consent?'],
 de:['Was hast du gestern Abend gemacht?','Was würde dir den Alltag erleichtern?','Wann könnte Schweigen als Zustimmung missverstanden werden?'],
 fr:['Qu’as-tu fait hier soir ?','Qu’est-ce qui te faciliterait la vie au quotidien ?','Quand le silence peut-il être pris à tort pour un accord ?'],
 es:['¿Qué hiciste anoche?','¿Qué te facilitaría el día a día?','¿Cuándo podría confundirse el silencio con el consentimiento?'],
 pt:['O que você fez ontem à noite?','O que facilitaria o seu dia a dia?','Quando o silêncio pode ser confundido com consentimento?'],
 da:['Hvad lavede du i går aftes?','Hvad ville gøre din hverdag lettere?','Hvornår kan tavshed misforstås som samtykke?'],
 it:['Cosa hai fatto ieri sera?','Cosa ti semplificherebbe la vita quotidiana?','Quando si può scambiare il silenzio per consenso?'],
 sv:['Vad gjorde du i går kväll?','Vad skulle göra din vardag lättare?','När kan tystnad misstas för samtycke?'],
 nl:['Wat heb je gisteravond gedaan?','Wat zou het dagelijks leven makkelijker voor je maken?','Wanneer kan zwijgen ten onrechte als instemming worden opgevat?'],
};
const nuance={
 nb:['Når kan en presis forklaring likevel villede?','Hva kan gå tapt når en historie blir fortalt på nytt?'],
 en:['When might an accurate explanation still mislead?','What can get lost when a story is retold?'],
 de:['Wann kann eine genaue Erklärung trotzdem irreführen?','Was kann beim Nacherzählen einer Geschichte verloren gehen?'],
 fr:['Quand une explication exacte peut-elle malgré tout induire en erreur ?','Que risque-t-on de perdre en racontant une histoire à nouveau ?'],
 es:['¿Cuándo puede resultar engañosa una explicación exacta?','¿Qué puede perderse al volver a contar una historia?'],
 pt:['Quando uma explicação precisa ainda pode enganar?','O que pode se perder ao recontar uma história?'],
 da:['Hvornår kan en præcis forklaring alligevel vildlede?','Hvad kan gå tabt, når en historie genfortælles?'],
 it:['Quando può essere fuorviante una spiegazione precisa?','Cosa si rischia di perdere raccontando di nuovo una storia?'],
 sv:['När kan en korrekt förklaring ändå vilseleda?','Vad kan gå förlorat när en berättelse återges?'],
 nl:['Wanneer kan een nauwkeurige uitleg toch misleidend zijn?','Wat kan er verloren gaan bij het navertellen van een verhaal?'],
};
function starts(lang,level){
 const [topic,day,hobby,meal,weekend]=freeOpenings[lang], [recent,change]=prompts[lang], [yesterday,easier,silence]=extra[lang];
 const [precision,story]=nuance[lang];
 return {A1:[topic,hobby,meal,day,weekend],A2:[day,weekend,yesterday,hobby,meal],B1:[recent,easier,weekend,day,yesterday],
   B2:[change,easier,recent,story,topic],C1:[change,silence,easier,precision,story],C2:[silence,precision,story,change,recent]}[level];
}
// Opening questions whose natural answer needs a structure the learner keeps missing.
function practises(lang,level){
 const list=starts(lang,level),[,,,meal,weekend]=freeOpenings[lang],[recent]=prompts[lang],[yesterday]=extra[lang];
 const wanted={past_tense:[yesterday,meal,recent],perfect_auxiliary:[yesterday],main_clause_word_order:[yesterday,weekend]};
 return Object.fromEntries(Object.entries(wanted).map(([kind,all])=>[kind,all.filter(line=>list.includes(line))]).filter(([,all])=>all.length));
}
export const freeConversations = Object.keys(learningLanguages).flatMap(learningLanguage=>['A1','A2','B1','B2','C1','C2'].map(level=>({
 schemaVersion:2,id:`free-${learningLanguage==='nb'?'':learningLanguage+'-'}${level.toLowerCase()}`,familyId:'free',kind:'free',version:1,
 learningLanguage,level,maxTurns:30,states:['discussion'],initialState:'discussion',criteria:[],transitions:[],
 variants:[{id:'reference',opening:starts(learningLanguage,level)[0],openings:starts(learningLanguage,level),practises:practises(learningLanguage,level),facts:[]}],
 locales:Object.fromEntries(Object.entries(freeLocales).filter(([support])=>supportedPair(learningLanguage,support)).map(([support,[title,brief,learnerRole]])=>[support,{title,brief,learnerRole,partnerRole:'Nora',hint:brief,criteria:{}}])),
})));
