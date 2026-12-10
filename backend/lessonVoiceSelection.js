'use strict';
const catalog = require('./cartesiaVoiceCatalog.json');
const fail = (message, status) => Object.assign(new Error(message), {status});
const ROLES = {female: 'lessonFemale', male: 'lessonMale', nora: 'nora'};

// female/male are the dialogue speakers; nora is the course's tutor voice,
// used wherever the app speaks a single line (words, exercises, Nora's replies).
function lessonVoiceSelection(language, role) {
  const course = typeof language === 'string' && Object.hasOwn(catalog.courses, language) && catalog.courses[language];
  if (!course || !Object.hasOwn(ROLES, role)) throw fail('Limba sau vocea dialogului nu este validă.', 400);
  const selected = catalog.voices[course[ROLES[role]]];
  if (!selected?.languages.includes(language)) throw fail('Vocea dialogului nu este disponibilă.', 503);
  // Existing Norwegian overrides are scoped to Norwegian dialogue roles, never reused in other courses.
  const override = language === 'nb' && (role === 'female'
    ? process.env.CARTESIA_FEMALE_VOICE_ID || process.env.CARTESIA_VOICE_ID
    : role === 'male' ? process.env.CARTESIA_MALE_VOICE_ID : undefined);
  return {voiceId: override || selected.id, locale: course.locale};
}
module.exports = {lessonVoiceSelection};
