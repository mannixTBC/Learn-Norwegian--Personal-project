const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeAzureResult } = require('./pronunciation');

const word = (Word, scores, nested) => ({
  Word,
  Offset: 1800000,
  Duration: 4300000,
  ...(nested ? { PronunciationAssessment: scores } : scores),
  Phonemes: [nested ? { Phoneme: 'h', PronunciationAssessment: { AccuracyScore: 90 } } : { AccuracyScore: 90 }],
});

test('citește scorurile din răspunsul REST Azure (câmpuri directe)', () => {
  const result = normalizeAzureResult({
    RecognitionStatus: 'Success',
    NBest: [{
      Display: 'Hei.',
      AccuracyScore: 95, FluencyScore: 88, CompletenessScore: 100, PronScore: 92,
      Words: [word('Hei', { AccuracyScore: 95, ErrorType: 'None' }, false)],
    }],
  });
  assert.deepEqual(result.assessment, { pronunciationScore: 92, accuracy: 95, fluency: 88, completeness: 100 });
  assert.equal(result.words[0].accuracyScore, 95);
  assert.equal(result.words[0].errorType, 'None');
  assert.deepEqual(result.words[0].phonemes, [{ phoneme: '', accuracyScore: 90 }]);
  assert.equal(result.provider, 'azure-speech-pronunciation');
});

test('citește scorurile și în formatul imbricat al Speech SDK', () => {
  const result = normalizeAzureResult({
    NBest: [{
      Lexical: 'hei',
      PronunciationAssessment: { AccuracyScore: 70, FluencyScore: 60, CompletenessScore: 80, PronScore: 68 },
      Words: [word('hei', { AccuracyScore: 40, ErrorType: 'Mispronunciation' }, true)],
    }],
  });
  assert.deepEqual(result.assessment, { pronunciationScore: 68, accuracy: 70, fluency: 60, completeness: 80 });
  assert.equal(result.words[0].accuracyScore, 40);
  assert.equal(result.words[0].errorType, 'Mispronunciation');
  assert.deepEqual(result.words[0].phonemes, [{ phoneme: 'h', accuracyScore: 90 }]);
});
