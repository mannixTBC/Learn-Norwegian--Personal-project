const catalog=require('./voiceCatalog.json');
const localized = {...require('./norwegianTutorContent.json'), ...require('./additionalNorwegianTutorContent.json')};
const {currentLanguages}=require('./languageContext');
const replacements=require('./lessonPrompts.json');
// The generated courses open some lessons with a question about the printed
// dialogue, or with the line the learner is supposed to say. lessonPrompts.json
// replaces those by position, so regenerating a course never brings them back.
function withPrompts(lesson){
 const rows=replacements[lesson?.uid];
 if(!rows||!Array.isArray(lesson.conversationPrompts))return lesson;
 const {learningLanguage,supportLanguage}=currentLanguages();
 const own=rows.byCourse?.[learningLanguage]||{};
 const opening=lesson.conversationPrompts[0]?.[0];
 const conversationPrompts=lesson.conversationPrompts.map((prompt,index)=>{
  const row=own[index]||rows[index];
  return row?.[learningLanguage]&&row[supportLanguage]?[row[learningLanguage],row[supportLanguage]]:prompt;
 });
 const next=conversationPrompts[0]?.[0];
 const scene=value=>value===opening?next:value&&typeof value==='object'
  ?Object.fromEntries(Object.entries(value).map(([key,text])=>[key,text===opening?next:text])):value;
 const directions=Object.fromEntries(Object.entries(lesson.directions||{}).map(([key,direction])=>[key,{...direction,scenario:scene(direction.scenario)}]));
 return {...lesson,conversationPrompts,directions};
}
function tutorLesson(level, id, activityId) {
  if(require('./localTutorContent.cjs').active())return withPrompts(require('./localTutorContent.cjs').lesson(level,id,activityId));
 const support=currentLanguages().supportLanguage;
 return withPrompts(localized[support]?.lessons?.[level]?.[id] || (support==='ro'?catalog[level]?.[id]:null));
}
function helpText(text,values={},support=currentLanguages().supportLanguage){
 const translated=localized[support]?.messages?.[text] || text;
 return translated.replace(/\[\[([^\]]+)\]\]/g,(_,key)=>String(values[key]??''));
}
module.exports={tutorLesson,helpText};
