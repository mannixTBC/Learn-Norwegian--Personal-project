// Shared by the phone and Voice. A memory is optional. Discard unknown legacy
// entries and model output instead of trying to identify every possible name.
export const languageProfiles=['','short phrases','simple sentences','connected sentences','detailed explanations','nuanced discussion'];
const preferences=[
 [['jeg liker'],['jazz','tennis','fotball','musikk','bøker','å lese','å gå på tur','å lage mat','svømming','ski','dans','å reise']],
 [['i like','i love','i enjoy'],['jazz','tennis','football','soccer','music','books','reading','hiking','cooking','swimming','skiing','dancing','travel','travelling','traveling','cycling']],
 [['ich mag'],['jazz','tennis','fußball','musik','bücher','lesen','wandern','kochen','schwimmen','skifahren','tanzen','reisen']],
 [['jeg kan lide'],['jazz','tennis','fodbold','musik','bøger','at læse','at gå ture','at lave mad','svømning','dans','at rejse']],
 [['jag gillar'],['jazz','tennis','fotboll','musik','böcker','att läsa','att vandra','att laga mat','simning','dans','att resa']],
 [['me gusta'],['el jazz','el tenis','el fútbol','la música','leer','el senderismo','cocinar','nadar','esquiar','bailar','viajar']],
 [["j'aime"],['le jazz','le tennis','le football','la musique','les livres','lire','la randonnée','cuisiner','nager','le ski','danser','voyager']],
 [['mi piace'],['il jazz','il tennis','il calcio','la musica','leggere','camminare','cucinare','nuotare','sciare','ballare','viaggiare']],
 [['gosto de','eu gosto de'],['jazz','tênis','ténis','futebol','música','livros','ler','caminhar','cozinhar','nadar','esquiar','dançar','viajar']],
 [['ik hou van','ik houd van'],['jazz','tennis','voetbal','muziek','boeken','lezen','wandelen','koken','zwemmen','skiën','dansen','reizen']],
];
const sentences=new Set(preferences.flatMap(([starts,topics])=>starts.flatMap(start=>topics.map(topic=>start+' '+topic))));
export function hobbyPreference(value){
 return typeof value==='string'&&sentences.has(value.trim().toLowerCase().replace(/’/g,"'").replace(/[.!]$/u,''));
}
export function safeProfile(value){
 return languageProfiles.includes(value)?value:'';
}
// The kinds of mistake that may be remembered from one conversation to the next, each
// with how often it was made. Only these words are kept: never what the learner wrote,
// nor its corrected form, which can hold names, places or other personal details.
// Only kinds for which Nora can give an occasion (revisit.mjs) are worth keeping.
export const errorKinds=['main_clause_word_order','past_tense','perfect_auxiliary'];
export function readPatterns(value,now,maxAge){
 const kept=new Map();
 for(const row of (Array.isArray(value)?value:[]).slice(0,50)){
  if(!errorKinds.includes(row?.kind)||!Number.isInteger(row.count)||row.count<0||row.count>9)continue;
  if(!Number.isSafeInteger(row.updatedAt)||row.updatedAt>now||now-row.updatedAt>=maxAge)continue;
  if(!(kept.get(row.kind)?.updatedAt>=row.updatedAt))kept.set(row.kind,{kind:row.kind,count:row.count,updatedAt:row.updatedAt});
 }
 return [...kept.values()];
}
