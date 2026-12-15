'use strict';
const {currentLanguages} = require('./languageContext');
const questions = require('./missionQuestions.json');

// Each column represents the same meaning in the course and support languages.
// Names referring to a character are supplied by the course, never by the user.
const examples = {
  nb:['Jeg heter Ada.','Jeg heter Leo.','Jeg står opp klokka sju.','Jeg står opp klokka åtte.','Naboen heter _.','Kollegaen heter _.','Jeg forstår ikke.','Kan du gjenta?','Kan du snakke saktere?'],
  en:["My name is Ada.","I'm Leo.","I get up at seven.","I get up at eight.","The neighbour's name is _.","My colleague's name is _.","I don't understand.","Could you repeat that?","Could you speak more slowly?"],
  de:['Ich heiße Ada.','Ich heiße Leo.','Ich stehe um sieben Uhr auf.','Ich stehe um acht Uhr auf.','Meine Nachbarin heißt _.','Mein Kollege heißt _.','Ich verstehe nicht.','Kannst du das wiederholen?','Kannst du langsamer sprechen?'],
  da:['Jeg hedder Ada.','Jeg hedder Leo.','Jeg står op klokken syv.','Jeg står op klokken otte.','Min nabo hedder _.','Min kollega hedder _.','Jeg forstår ikke.','Kan du gentage det?','Kan du tale langsommere?'],
  sv:['Jag heter Ada.','Jag heter Leo.','Jag går upp klockan sju.','Jag går upp klockan åtta.','Min granne heter _.','Min kollega heter _.','Jag förstår inte.','Kan du upprepa det?','Kan du prata långsammare?'],
  es:['Me llamo Ada.','Me llamo Leo.','Me levanto a las siete.','Me levanto a las ocho.','Mi vecina se llama _.','Mi compañero se llama _.','No entiendo.','¿Puedes repetirlo?','¿Puedes hablar más despacio?'],
  fr:['Je m’appelle Ada.','Je m’appelle Leo.','Je me lève à sept heures.','Je me lève à huit heures.','Ma voisine s’appelle _.','Mon collègue s’appelle _.','Je ne comprends pas.','Tu peux répéter ?','Tu peux parler plus lentement ?'],
  it:['Mi chiamo Ada.','Mi chiamo Leo.','Mi alzo alle sette.','Mi alzo alle otto.','Il mio vicino si chiama _.','Il mio collega si chiama _.','Non capisco.','Puoi ripetere?','Puoi parlare più lentamente?'],
  pt:['Eu me chamo Ada.','Eu me chamo Leo.','Eu me levanto às sete.','Eu me levanto às oito.','Minha vizinha se chama _.','Meu colega se chama _.','Não entendo.','Pode repetir?','Pode falar mais devagar?'],
  nl:['Ik heet Ada.','Ik heet Leo.','Ik sta om zeven uur op.','Ik sta om acht uur op.','Mijn buurvrouw heet _.','Mijn collega heet _.','Ik begrijp het niet.','Kun je dat herhalen?','Kun je langzamer praten?'],
  ro:['Mă numesc Ada.','Mă numesc Leo.','Mă ridic din pat la șapte.','Mă ridic din pat la opt.','Vecina se numește _.','Colegul se numește _.','Nu înțeleg.','Poți repeta?','Poți vorbi mai încet?'],
  pl:['Mam na imię Ada.','Mam na imię Leo.','Wstaję o siódmej.','Wstaję o ósmej.','Sąsiadka ma na imię _.','Kolega ma na imię _.','Nie rozumiem.','Możesz powtórzyć?','Możesz mówić wolniej?'],
  lt:['Mano vardas Ada.','Mano vardas Leo.','Keliuosi septintą.','Keliuosi aštuntą.','Kaimynės vardas _.','Kolegos vardas _.','Nesuprantu.','Ar gali pakartoti?','Ar gali kalbėti lėčiau?'],
  uk:['Мене звати Ада.','Мене звати Лео.','Я встаю о сьомій.','Я встаю о восьмій.','Сусідку звати _.','Колегу звати _.','Я не розумію.','Можеш повторити?','Можеш говорити повільніше?'],
  ar:['اسمي آدا.','اسمي ليو.','أستيقظ في السابعة.','أستيقظ في الثامنة.','اسم الجارة _.','اسم الزميل _.','لا أفهم.','هل يمكنك التكرار؟','هل يمكنك التحدث ببطء أكثر؟'],
};
const maleNeighbour={ro:'Vecinul se numește _.',en:"The neighbour's name is _.",de:'Mein Nachbar heißt _.',es:'Mi vecino se llama _.',pl:'Sąsiad ma na imię _.',lt:'Kaimyno vardas _.',uk:'Сусіда звати _.',ar:'اسم الجار _.'};
const colleague = {en:'James',fr:'Marc',es:'Pablo',it:'Marco',pt:'Lucas'};
const normalize = value => value.toLowerCase().replace(/[\p{P}\s]+/gu,'');
// Used only if the generated follow-up is missing, repeated or malformed.
const fallback={
 "ro": [
  "Și apoi?",
  "Ce variantă ți se potrivește?",
  "Care e următorul pas concret?",
  "Ce alternativă ai accepta?",
  "Ce condiție ar schimba propunerea?",
  "Ce rezervă importantă ar trebui menționată?"
 ],
 "nb": [
  "Og så?",
  "Hva passer best for deg?",
  "Hva er neste konkrete steg?",
  "Hvilket alternativ kunne du godta?",
  "Hvilken betingelse ville endret forslaget?",
  "Hvilket viktig forbehold bør vi ta med?"
 ],
 "en": [
  "And then?",
  "Which option suits you best?",
  "What is the next concrete step?",
  "Which alternative would you accept?",
  "What condition would change the proposal?",
  "What important qualification should we include?"
 ],
 "de": [
  "Und dann?",
  "Was passt dir am besten?",
  "Was ist der nächste konkrete Schritt?",
  "Welche Alternative würdest du akzeptieren?",
  "Welche Bedingung würde den Vorschlag ändern?",
  "Welchen wichtigen Vorbehalt sollten wir erwähnen?"
 ],
 "es": [
  "¿Y después?",
  "¿Qué opción te conviene más?",
  "¿Cuál es el siguiente paso concreto?",
  "¿Qué alternativa aceptarías?",
  "¿Qué condición cambiaría la propuesta?",
  "¿Qué salvedad importante deberíamos mencionar?"
 ],
 "da": [
  "Og så?",
  "Hvad passer dig bedst?",
  "Hvad er det næste konkrete skridt?",
  "Hvilket alternativ ville du acceptere?",
  "Hvilken betingelse ville ændre forslaget?",
  "Hvilket vigtigt forbehold bør vi nævne?"
 ],
 "sv": [
  "Och sedan?",
  "Vad passar dig bäst?",
  "Vilket är nästa konkreta steg?",
  "Vilket alternativ skulle du godta?",
  "Vilket villkor skulle ändra förslaget?",
  "Vilket viktigt förbehåll bör vi nämna?"
 ],
 "it": [
  "E poi?",
  "Quale opzione preferisci?",
  "Qual è il prossimo passo concreto?",
  "Quale alternativa accetteresti?",
  "Quale condizione cambierebbe la proposta?",
  "Quale importante precisazione dovremmo includere?"
 ],
 "pt": [
  "E depois?",
  "Qual opção é melhor para você?",
  "Qual é o próximo passo concreto?",
  "Que alternativa você aceitaria?",
  "Que condição mudaria a proposta?",
  "Que ressalva importante deveríamos mencionar?"
 ],
 "fr": [
  "Et après ?",
  "Quelle option te convient le mieux ?",
  "Quelle est la prochaine étape concrète ?",
  "Quelle alternative accepterais-tu ?",
  "Quelle condition modifierait la proposition ?",
  "Quelle réserve importante faudrait-il mentionner ?"
 ],
 "nl": [
  "En dan?",
  "Welke optie past het beste bij je?",
  "Wat is de volgende concrete stap?",
  "Welk alternatief zou je accepteren?",
  "Welke voorwaarde zou het voorstel veranderen?",
  "Welk belangrijk voorbehoud moeten we noemen?"
 ],
 "uk": [
  "А потім?",
  "Який варіант тобі підходить?",
  "Який наступний конкретний крок?",
  "Яку альтернативу ти приймеш?",
  "Яка умова змінила б пропозицію?",
  "Яке важливе застереження слід згадати?"
 ],
 "ar": [
  "وماذا بعد؟",
  "أي خيار يناسبك أكثر؟",
  "ما الخطوة العملية التالية؟",
  "ما البديل الذي تقبله؟",
  "ما الشرط الذي قد يغيّر المقترح؟",
  "ما التحفّظ المهم الذي ينبغي ذكره؟"
 ],
 "pl": [
  "A potem?",
  "Która opcja najlepiej ci odpowiada?",
  "Jaki jest następny konkretny krok?",
  "Jaka alternatywa jest dla ciebie do przyjęcia?",
  "Jaki warunek zmieniłby propozycję?",
  "O jakim ważnym zastrzeżeniu należy wspomnieć?"
 ],
 "lt": [
  "O paskui?",
  "Kuris variantas tau labiausiai tinka?",
  "Koks kitas konkretus žingsnis?",
  "Kuri alternatyva tau būtų priimtina?",
  "Kokia sąlyga pakeistų pasiūlymą?",
  "Kokią svarbią išlygą reikėtų paminėti?"
 ]
};
// A1.3 practices digits, a fictional number and asking for repetition.
// Keep all three turns aligned with those objectives, including the spoken prompt.
const contact = {
  nb:['Kan du si tallene fra null til fem?','Hva er et oppdiktet telefonnummer?','Hvordan ber du noen gjenta nummeret?'],
  en:['Can you count from zero to five?','Can you give me a made-up phone number?','How do you ask someone to repeat the number?'],
  de:['Kannst du von null bis fünf zählen?','Kannst du mir eine erfundene Telefonnummer nennen?','Wie bittest du jemanden, die Nummer zu wiederholen?'],
  da:['Kan du sige tallene fra nul til fem?','Hvad er et opdigtet telefonnummer?','Hvordan beder du nogen om at gentage nummeret?'],
  sv:['Kan du räkna från noll till fem?','Kan du säga ett påhittat telefonnummer?','Hur ber du någon att upprepa numret?'],
  es:['¿Puedes contar de cero a cinco?','¿Puedes decirme un número de teléfono inventado?','¿Cómo le pides a alguien que repita el número?'],
  fr:['Tu peux compter de zéro à cinq ?','Tu peux me donner un numéro de téléphone inventé ?','Comment tu demandes de répéter le numéro ?'],
  it:['Puoi contare da zero a cinque?','Puoi dirmi un numero di telefono inventato?','Come chiedi a qualcuno di ripetere il numero?'],
  pt:['Você pode contar de zero a cinco?','Pode dizer um número de telefone inventado?','Como você pede para alguém repetir o número?'],
  nl:['Kun je van nul tot vijf tellen?','Kun je een verzonnen telefoonnummer noemen?','Hoe vraag je iemand het nummer te herhalen?'],
  ro:['Poți număra de la zero la cinci?','Poți spune un număr de telefon inventat?','Cum rogi pe cineva să repete numărul?'],
  pl:['Czy możesz policzyć od zera do pięciu?','Czy możesz podać zmyślony numer telefonu?','Jak poprosisz kogoś o powtórzenie numeru?'],
  lt:['Ar gali suskaičiuoti nuo nulio iki penkių?','Ar gali pasakyti išgalvotą telefono numerį?','Kaip paprašysi pakartoti numerį?'],
  uk:['Можеш порахувати від нуля до п’яти?','Можеш назвати вигаданий номер телефону?','Як попросиш когось повторити номер?'],
  ar:['هل يمكنك العد من صفر إلى خمسة؟','هل يمكنك ذكر رقم هاتف خيالي؟','كيف تطلب من شخص أن يكرر الرقم؟'],
};
const requests = {
  // Repeat, the fictional number, ask a colleague for help, colleague's response.
  nb:['Kan du gjenta?', 'Ja, en, to, tre, fire, fem, seks, sju, åtte.', 'Kan du hjelpe meg?', 'Ja, selvfølgelig.'],
  en:['Can you repeat that?', 'Yes, one, two, three, four, five, six, seven, eight.', 'Can you help me?', 'Yes, of course.'],
  de:['Kannst du das wiederholen?', 'Ja, eins, zwei, drei, vier, fünf, sechs, sieben, acht.', 'Kannst du mir helfen?', 'Ja, natürlich.'],
  da:['Kan du gentage?', 'Ja, en, to, tre, fire, fem, seks, syv, otte.', 'Kan du hjælpe mig?', 'Ja, selvfølgelig.'],
  sv:['Kan du upprepa?', 'Ja, ett, två, tre, fyra, fem, sex, sju, åtta.', 'Kan du hjälpa mig?', 'Ja, självklart.'],
  es:['¿Puedes repetir?', 'Sí, uno, dos, tres, cuatro, cinco, seis, siete, ocho.', '¿Puedes ayudarme?', 'Sí, claro.'],
  fr:['Tu peux répéter ?', 'Oui, un, deux, trois, quatre, cinq, six, sept, huit.', 'Tu peux m’aider ?', 'Oui, bien sûr.'],
  it:['Puoi ripetere?', 'Sì, uno, due, tre, quattro, cinque, sei, sette, otto.', 'Puoi aiutarmi?', 'Sì, certo.'],
  pt:['Você pode repetir?', 'Sim, um, dois, três, quatro, cinco, seis, sete, oito.', 'Você pode me ajudar?', 'Sim, claro.'],
  nl:['Kun je dat herhalen?', 'Ja, één, twee, drie, vier, vijf, zes, zeven, acht.', 'Kun je me helpen?', 'Ja, natuurlijk.'],
};
function lessonPlan(lesson) {
  if(lesson.uid==='a1-contact-details'){
    const {learningLanguage:lang,supportLanguage:support}=currentLanguages();
    return {...lesson,conversationPrompts:contact[lang].map((q,i)=>[q,contact[support][i]])};
  }
  const entry=questions[lesson.uid];
  const row=entry?.byCourse?.[currentLanguages().learningLanguage]||entry;
  if(!row) return lesson;
  const {learningLanguage:lang,supportLanguage:support}=currentLanguages();
  // Do not assess unobservable use of translations or self-reflection in role.
  const index=['a1','a2','b1','b2','c1','c2'].indexOf(lesson.uid.slice(0,2));
  const scene=lesson.dialogue.map(line=>line[1]).join(' ').toLowerCase();
  const vocabulary=lesson.vocabulary.filter(item=>item[0].toLowerCase().split(/\s+/u)
    .some(word=>word.length>3&&scene.includes(word)));
  return {...lesson, mission:true, vocabulary, recycledVocabulary:[], reading:undefined,objectives:lesson.objectives.slice(0,1),
    production:{...lesson.production,criteria:lesson.production.criteria.slice(1,2)},
    missionFallback:[fallback[lang][index],fallback[support][index]],
    conversationPrompts:[[row[lang],row[support]]]};
}
function openingExamples(context, question) {
  const {lesson,level,lessonId:n}=context;
  if(level!=='A1'||question!==lesson.conversationPrompts[0]?.[0]) return [];
  const {learningLanguage:lang,supportLanguage:support}=currentLanguages();
  const indexes={1:[0,1],4:[0,1],7:[4],9:[2,3],21:[5],22:[6,7],24:[0,1]}[n];
  if(!indexes) return [];
  const name=n===7?(lang==='it'?'Paolo':'Nora'):(colleague[lang]||'Erik');
  if(n===7 || n===21) {
    if(!lesson.dialogue.some(line=>line[1].includes(name))) return [];
    return [{answer:examples[lang][indexes[0]].replace('_',name),translation:(n===7&&lang==='it'?maleNeighbour[support]:examples[support][indexes[0]]).replace('_',name)},
      {answer:name,translation:name}];
  }
  return indexes.map(i=>({answer:examples[lang][i],translation:examples[support][i]}));
}
function instruction(context){
  if(context?.lesson.uid!=='a1-clarification-instructions')return null;
  const text=context.lesson.dialogue[2]?.[1];
  return text&&!text.includes('?')?text:null;
}
// A request to repeat can itself be the communicative act being practised.
function clarification(context,session,text) {
  if(!context?.lesson||!session?.lastQuestion)return null;
  const lang=currentLanguages().learningLanguage;
  const course=examples[lang];
  const {uid,conversationPrompts}=context.lesson;
  // Match the actual question, not the turn number. Outside this prompt the
  // same words must still give the learner playback or support.
  if(session.lastQuestion===conversationPrompts?.[2]?.[0]&&requests[lang]){
    const [repeat,number,help,yes]=requests[lang];
    if(uid==='a1-contact-details'&&[repeat,course[7]].some(line=>normalize(line)===normalize(text)))
      return {id:'o2',index:2,reply:number,criterion:normalize(repeat)===normalize(text)?'c2':null};
    if(uid==='a1-first-workday'&&normalize(text)===normalize(help))
      return {id:'o2',index:2,reply:yes};
  }
  if(uid!=='a1-clarification-instructions')return null;
  const usual=course.findIndex(s=>normalize(s)===normalize(text));
  // The scripted dialogue sometimes uses a shorter synonym.
  const [first,second]=context.lesson.dialogue[0][1].split('?');
  const idx=usual>=0?usual:normalize(first)===normalize(text)?7:
    second&&normalize(second)===normalize(text)?6:-1;
  const asked=context.lesson.conversationPrompts.findIndex(([q])=>q===session.lastQuestion);
  if(asked===0 && (idx===6||idx===7)) return {id:idx===6?'o0':'o1',index:0};
  if(asked===1 && idx===8) return {id:'o1',index:1};
  return null;
}
module.exports={lessonPlan,openingExamples,clarification,instruction};
