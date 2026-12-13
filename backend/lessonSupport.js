const {currentLanguages} = require('./languageContext');

// Only the framing is translated. The supplied example stays in the course language.
const messages = {
  ro:['Poți spune „{0}”. Încearcă apoi cu propriile cuvinte.', 'Întrebarea înseamnă „{0}”. Răspunde cât poți de simplu.', 'Poți cere să repet întrebarea. Încearcă un răspuns scurt.', 'Ai repetat întrebarea. Încearcă un răspuns scurt.', 'Nu am înțeles sigur. Confirmă ce ai spus sau încearcă din nou.'],
  en:['You could say “{0}”. Now try it in your own words.', 'The question means “{0}”. Keep your answer simple.', 'You can ask me to repeat the question. Try a short answer.', 'You repeated the question. Try a short answer.', 'I’m not sure I understood. Confirm what you said or try again.'],
  de:['Du könntest „{0}“ sagen. Versuche es jetzt mit eigenen Worten.', 'Die Frage bedeutet „{0}“. Antworte möglichst einfach.', 'Ich kann die Frage wiederholen. Versuche eine kurze Antwort.', 'Du hast die Frage wiederholt. Versuche eine kurze Antwort.', 'Ich bin mir nicht sicher, ob ich dich verstanden habe. Bestätige deine Antwort oder versuche es erneut.'],
  es:['Puedes decir «{0}». Ahora inténtalo con tus propias palabras.', 'La pregunta significa «{0}». Responde de forma sencilla.', 'Puedes pedirme que repita la pregunta. Prueba con una respuesta breve.', 'Has repetido la pregunta. Prueba con una respuesta breve.', 'No sé si te he entendido bien. Confirma lo que has dicho o inténtalo de nuevo.'],
  lt:['Gali pasakyti „{0}“. Dabar pabandyk savais žodžiais.', 'Klausimas reiškia „{0}“. Atsakyk paprastai.', 'Gali paprašyti pakartoti klausimą. Pabandyk atsakyti trumpai.', 'Pakartojai klausimą. Pabandyk atsakyti trumpai.', 'Nežinau, ar teisingai supratau. Patvirtink savo atsakymą arba pabandyk dar kartą.'],
  pl:['Możesz powiedzieć „{0}”. Teraz spróbuj własnymi słowami.', 'Pytanie znaczy „{0}”. Odpowiedz jak najprościej.', 'Możesz poprosić o powtórzenie pytania. Spróbuj krótko odpowiedzieć.', 'To było powtórzenie pytania. Spróbuj krótko odpowiedzieć.', 'Nie mam pewności, czy dobrze rozumiem. Potwierdź odpowiedź lub spróbuj ponownie.'],
  uk:['Можна сказати «{0}». Тепер спробуй своїми словами.', 'Запитання означає «{0}». Відповідай якомога простіше.', 'Можеш попросити мене повторити запитання. Спробуй відповісти коротко.', 'Це повторення запитання. Спробуй відповісти коротко.', 'Я не впевнена, що правильно зрозуміла. Підтвердь відповідь або спробуй ще раз.'],
  ar:['يمكنك قول «{0}». حاول الآن التعبير بكلماتك.', 'معنى السؤال هو «{0}». أجب ببساطة.', 'يمكنك أن تطلب مني تكرار السؤال. حاول أن تجيب بإيجاز.', 'لقد كررت السؤال. حاول أن تجيب بإيجاز.', 'لست متأكدة من أنني فهمتك. أكّد إجابتك أو حاول مرة أخرى.'],
};
function lessonSupport(kind, example='') {
  const index = ['example','translation','hint','echo','unclear'].indexOf(kind);
  return (messages[currentLanguages().supportLanguage] || messages.ro)[index].replace('{0}', () => example);
}
module.exports = {lessonSupport};
