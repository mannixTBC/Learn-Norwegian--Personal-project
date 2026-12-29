import {validateReview} from './review.mjs';
import {errorKinds,hobbyPreference,readPatterns,safeProfile} from './memoryPolicy.mjs';
import {NOTES_LIMIT} from './languageNotes.mjs';
import {countPatterns,openingFor,practisedKind} from './revisit.mjs';
import {assent,exchangeProof,interactionReady,groundedCoach} from './pedagogy.mjs';
import {check, text, validateScenario} from './contract.mjs';
import {groundedQuote} from './evidence.mjs';
import {LANGUAGE_CHANCES,consistentRatings,inTestedLanguage,languageBlocks,languageNotice,languageStatus,mergeRatings} from './levelLanguage.mjs';

export function validateCommand(command) {
  check(command && text(command.commandId, 100) && Number.isSafeInteger(command.expectedRevision)
    && command.expectedRevision >= 0, 'INVALID_COMMAND');
  const fields = {turn: ['text', 'source'], help: ['kind'], finish: [],report: [],liveStart:[],liveTranscript:['messages']};
  check(Object.hasOwn(fields, command.type), 'INVALID_COMMAND');
  const allowed = ['type', 'commandId', 'expectedRevision', ...fields[command.type]];
  check(Object.keys(command).every(key => allowed.includes(key)), 'INVALID_COMMAND');
  if (command.type === 'turn') check(text(command.text, 1200) && ['text', 'voice'].includes(command.source), 'INVALID_TURN');
  if (command.type === 'help') check(['hint', 'example', 'translation'].includes(command.kind), 'INVALID_HELP');
  if(command.type==='liveTranscript'){
    check(Array.isArray(command.messages)&&command.messages.length>0&&command.messages.length<=6,'INVALID_TRANSCRIPT');
    for(const m of command.messages)check(m&&Object.keys(m).every(k=>['id','role','text','order'].includes(k))&&Number.isInteger(m.order)&&m.order>=0&&m.order<120&&text(m.id,100)&&['user','assistant'].includes(m.role)&&text(m.text,1800),'INVALID_TRANSCRIPT');
    check(new Set(command.messages.map(m=>m.id)).size===command.messages.length,'INVALID_TRANSCRIPT');
  }
}

// Translating the partner's line is comprehension support; only help that
// supplies the learner's own words makes a completion "supported".
const autonomy = help => help.some(item => item.kind !== 'translation') ? 'supported' : 'independent';
// A stable choice per session, so retries and resumes see the same opening.
const pick = (list, seed) => list[[...seed].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % list.length];

// Implicit memory of free conversation. The phone keeps it and sends it when a
// conversation starts; the server never stores it beyond the session. notes are
// short recollections of what the learner said about themselves, level is a
// note on how they actually spoke, patterns count kinds of mistakes (never their
// words). None of them is shown in the chat.
const MEMORY_AGE = 90 * 24 * 60 * 60 * 1000;
export function readMemory(value, now) {
  if (value === undefined || value === null) return undefined;
  if(value?.disabled===true)return {disabled:true,notes:[],level:''};
  check(typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => ['notes', 'level', 'levelUpdatedAt', 'patterns'].includes(key)), 'INVALID_MEMORY');
  const notes = value.notes ?? [], level = value.level ?? '';
  check(Array.isArray(notes) && notes.length <= 8 && notes.every(note => note && typeof note === 'object'
    && Object.keys(note).every(key => ['text', 'updatedAt'].includes(key)) && text(note.text, 240) && Number.isSafeInteger(note.updatedAt)), 'INVALID_MEMORY');
  check(typeof level === 'string' && level.length <= 300, 'INVALID_MEMORY');
  const stamp = value.levelUpdatedAt;
  const patterns = readPatterns(value.patterns, now, MEMORY_AGE);
  const recent = safeProfile(level.trim()) && Number.isSafeInteger(stamp) && stamp <= now && now - stamp < MEMORY_AGE;
  return {notes: notes.filter(note => hobbyPreference(note.text) && note.updatedAt <= now && now - note.updatedAt < MEMORY_AGE).map(note => ({text: note.text.trim(), updatedAt: note.updatedAt})), level: recent ? level.trim() : '', ...(recent ? {levelUpdatedAt: stamp} : {}), ...(patterns.length ? {patterns} : {})};
}

// The counted mistakes lie beside the memory in a stored session: servers from before
// them refuse a memory with an unknown key. They count only while there is a memory, so
// forgetting it (which removes snapshot.memory) also ends their use.
const storedPatterns = (session, now) => session.memory && !session.memory.disabled ? readPatterns(session.patterns, now, MEMORY_AGE) : [];

// Twelve hours: a learner can leave a conversation and resume it the same day.
export function createSession({scenario, sessionId, ownerId, supportLanguage, mode, variantId, now, memory, ttlMs = 43200000}) {
  validateScenario(scenario);
  check(text(sessionId, 100) && text(ownerId, 100), 'INVALID_IDENTITY');
  check(scenario.kind==='free'?['free','live'].includes(mode):['guided', 'scenario'].includes(mode), 'UNSUPPORTED_MODE');
  check(Object.hasOwn(scenario.locales, supportLanguage), 'UNSUPPORTED_LANGUAGE_PAIR');
  check(Number.isSafeInteger(now) && Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= 86400000, 'INVALID_CLOCK');
  const variant = scenario.variants.find(v => v.id === variantId);
  check(variant, 'UNKNOWN_VARIANT');
  check(memory === undefined || memory === null || ['free', 'live'].includes(mode), 'INVALID_MEMORY');
  const remembered = readMemory(memory, now);
  const {patterns, ...stored} = remembered || {};
  // A difficulty the learner keeps meeting chooses the opening question in about one
  // conversation of three; otherwise the openings vary as before.
  const occasion = mode === 'free' && pick([true, false, false], sessionId + ':practice') ? openingFor(variant, remembered) : undefined;
  const openings = occasion?.openings || variant.openings;
  return {schemaVersion: 2, id: sessionId, ownerId, scenarioId: scenario.id, scenarioVersion: scenario.version,
    ...(scenario.levelCheck?{levelCheck:true}:{}),
    learningLanguage: scenario.learningLanguage, supportLanguage, mode, variantId, revision: 0,
    state: scenario.initialState, status: 'active', expiresAt: now + ttlMs, turnCount: 0,
    messages: mode==='live'?[]:[{id: 'opening', role: 'assistant', text: openings ? pick(openings, sessionId) : variant.opening}], help: [],
    assessment: scenario.criteria.map(c => ({id: c.id, status: 'missing', evidence: [], context: []})),
    receipts: [], outcome: null, ...(occasion ? {revisited: [{kind: occasion.kind, turn: -1}]} : {}), ...(remembered ? {memory: stored} : {}), ...(mode === 'free' && patterns ? {patterns} : {})};
}

export function authorize(session, ownerId, now) {
  check(session?.schemaVersion === 2 && session.ownerId === ownerId, 'SESSION_NOT_FOUND');
  check(Number.isSafeInteger(now), 'INVALID_CLOCK');
  check(now < session.expiresAt, 'SESSION_EXPIRED');
}

// What an assessment row still says once every unusable quotation is left out. lost:
// the row claimed a result that its remaining quotations cannot support.
function usableRow(scenario, criterion, messages, rows, ratings) {
  const row = rows.find(r => r?.id === criterion.id);
  const missing = lost => ({id: criterion.id, status: 'missing', evidence: [], context: [], lost});
  // A goal left out of the answer claims nothing.
  if (!row) return missing(false);
  if (!['met', 'missing', 'contradicted'].includes(row.status)) return missing(true);
  if (row.status === 'missing') return missing(false);
  const quotes = (key, role) => (Array.isArray(row[key]) ? row[key] : []).map(ref => groundedQuote(messages, ref, role)).filter(Boolean);
  const grounded = quotes('evidence', 'user');
  // A level test credits only what was said in the language being tested.
  const evidence = (scenario.levelCheck && row.status === 'met'
    ? grounded.filter(ref => inTestedLanguage(messages, ref, scenario.learningLanguage, ratings)) : grounded).slice(0, 3);
  if (!evidence.length) return missing(!grounded.length);
  // A word or two left over from an invented quotation does not carry the claim.
  if (row.status === 'met' && grounded.length < row.evidence.length && evidence.every(ref => (ref.quote.match(/[\p{L}\p{N}]+/gu) || []).length <= 2)) return missing(true);
  const position = ref => messages.findIndex(m => m.id === ref.messageId);
  // Partner words count as context only for something the learner said after them.
  const context = quotes('context', 'assistant').filter(ctx => evidence.some(ev => position(ctx) < position(ev))).slice(0, 3);
  if (criterion.requiresPartnerContext && row.status === 'met' && !context.length) return missing(true);
  return {id: criterion.id, status: row.status, evidence, context, lost: false};
}

// Goals the model claimed with quotations that cannot be found: worth asking again.
export function lostClaims(scenario, messages, rows, ratings) {
  if (!Array.isArray(rows) || scenario.criteria.length && !rows.length) return scenario.criteria.map(c => c.id);
  return scenario.criteria.filter(c => usableRow(scenario, c, messages, rows, ratings).lost).map(c => c.id);
}

// Goals the model says the learner took back, in words that cannot be found. Quotations of
// what a learner cancels are often inexact. The whole message named by the claim stands in
// for them, so that the caller can check that it came after the words credited before.
export function unquotedContradictions(scenario, messages, rows, ratings) {
  const lost = lostClaims(scenario, messages, rows, ratings);
  return (Array.isArray(rows) ? rows : []).filter(row => row?.status === 'contradicted' && lost.includes(row.id)).map(row => ({id: row.id, status: 'contradicted', context: [],
    evidence: (Array.isArray(row.evidence) ? row.evidence : []).map(ref => messages.find(m => m.role === 'user' && m.id === ref?.messageId)).filter(Boolean)
      .slice(0, 3).map(m => groundedQuote(messages, {messageId: m.id, quote: m.text}, 'user')).filter(Boolean)}));
}

// One bad quotation or row never discards the others. A goal is met only on words the
// learner really said. ratings: the language ratings of a level test (levelLanguage.mjs).
export function validateAssessment(scenario, messages, answer, ratings) {
  check(Array.isArray(answer), 'INVALID_ASSESSMENT');
  const rows = scenario.criteria.map(c => usableRow(scenario, c, messages, answer, ratings));
  // Drop any model fields beyond the explicit evidence contract.
  return scenario.criteria.map(c => {
    const row = rows.find(r => r.id === c.id);
    // An assent can confirm a proposal but cannot demonstrate other skills.
    // A one- or two-word fragment reused across three separate acts needs
    // clarification. An actual confirmation is checked against its offer below.
    const fragment = row.evidence.length===1 && row.evidence[0];
    if (row.status==='met' && fragment && !assent(fragment.quote) &&
        (fragment.quote.match(/[\p{L}\p{N}]+/gu)||[]).length<=2 &&
        rows.filter(other=>other.status==='met' && other.evidence.some(ev=>
          ev.messageId===fragment.messageId && ev.quote===fragment.quote)).length>=3) {
      return {id:c.id,status:'missing',evidence:[],context:[]};
    }
    if (row.status === 'met' && row.evidence.every(ref => assent(ref.quote.trim()))) {
      const proposal = c.requiresPartnerContext && !scenario.levelCheck && scenario.familyId!=='v2-gym-locker' &&
        row.context.some(ref => ref.messageId!=='opening' &&
        ! /^(?:hei|hi|hello|hallo|hola|ciao|hej|olá|bonjour|god morgen|good morning|guten tag|buenos días)[\s!.,?]*$/iu.test(ref.quote) && (ref.quote.match(/[\p{L}\p{N}]+/gu) || []).length >= 2);
      if (!proposal) return {id: c.id, status: 'missing', evidence: [], context: []};
    }
    const refs = key => row[key].map(r => ({messageId: r.messageId, quote: r.quote}));
    return {id: c.id, status: row.status, evidence: refs('evidence'), context: refs('context')};
  });
}

export function assessmentDisposition(scenario, session, criteria) {
  const met = new Set(criteria.filter(c => c.status === 'met').map(c => c.id));
  const reached = scenario.levelCheck&&!interactionReady(session.messages,session.exchange)?undefined:scenario.transitions.find(t => t.from === session.state && t.requires.every(key => met.has(key)));
  // Every goal is met but not in the language or at the level tested: a few more turns
  // to show it, then the test ends without a pass instead of going round in circles.
  const recovering = Boolean(scenario.levelCheck && reached && languageBlocks(languageStatus(scenario, session.messages, session.languageRatings)));
  const spent = recovering && (session.languageChances || 0) >= LANGUAGE_CHANCES;
  const transition = recovering ? undefined : reached;
  return {transition, recovering, spent, done: Boolean(transition?.terminal) || spent || session.turnCount + 1 >= scenario.maxTurns};
}

export function validateLanguageNotes(notes, messages) {
  check(Array.isArray(notes) && notes.length <= NOTES_LIMIT, 'INVALID_FEEDBACK');
  return notes.map(note => {
    const message = messages.find(m => m.id === note?.messageId);
    check(message?.role === 'user' && text(note.quote,600) && note.quote === note.quote.trim()
      && message.text.includes(note.quote) && text(note.suggestion,600) && text(note.explanation,800)
      && note.suggestion.trim() !== note.quote, 'INVALID_FEEDBACK');
    return {messageId:note.messageId,quote:note.quote,suggestion:note.suggestion.trim(),explanation:note.explanation.trim(),...(errorKinds.includes(note.kind)?{kind:note.kind}:{})};
  });
}

function feedbackFor(scenario, session, notes) {
  const labels = scenario.locales[session.supportLanguage].criteria;
  return {language:session.supportLanguage,
    achieved:session.assessment.filter(c => c.status === 'met').map(c => ({id:c.id,label:labels[c.id]})),
    remaining:session.assessment.filter(c => c.status !== 'met').map(c => ({id:c.id,label:labels[c.id],status:c.status,...(session.gaps?.[c.id]?{gap:session.gaps[c.id]}:{})})),
    languageNotes:notes,...(session.feedback?.coach?{coach:session.feedback.coach}:{})};
}

// Final report of a level test (levelCheck), asked for once after the test ends.
// The model writes comments in supportLanguage; statuses and quoted evidence come
// from the server's own assessment, never from the report.
// Share of goals a final level test needs to pass. The app's result screen uses
// the same value (src/features/studio/v2/levelTest.ts in the mobile repository).
export const LEVEL_TEST_PASS_SHARE = 0.8;
export const levelTestPassMark = total => Math.max(1, Math.ceil(total * LEVEL_TEST_PASS_SHARE));
// The one decision on a level test, for every way it can end.
function levelResult(scenario, session) {
  const language = languageStatus(scenario, session.messages, session.languageRatings);
  return {language, passed: !languageBlocks(language) && interactionReady(session.messages, session.exchange)
    && session.assessment.filter(c => c.status === 'met').length >= levelTestPassMark(scenario.criteria.length)};
}
export const REPORT_SKILLS = ['vocabulary', 'grammar', 'coherence', 'register', 'interaction'];
export const REPORT_RATINGS = ['strong', 'developing', 'needs_work', 'insufficient'];
export function validateReport(scenario, session, report) {
  check(report && typeof report === 'object' && !Array.isArray(report), 'INVALID_REPORT');
  const passed = session.outcome?.task === 'achieved', language = session.outcome?.language;
  const notice = passed ? '' : languageNotice(language, session.supportLanguage);
  // The evaluator validates a report and the engine validates it again before saving it:
  // the notice is added once and does not count against the length of the summary.
  const written = notice && typeof report.summary === 'string' && report.summary.startsWith(notice) ? report.summary.slice(notice.length).trim() : report.summary;
  check(text(written, 900), 'INVALID_REPORT');
  const goals = report.goals, skills = report.skills, advice = report.recommendations;
  check(Array.isArray(goals) && goals.length === scenario.criteria.length
    && new Set(goals.map(g => g?.id)).size === goals.length
    && scenario.criteria.every(c => goals.some(g => g?.id === c.id && text(g.comment, 500))), 'INVALID_REPORT');
  check(Array.isArray(skills) && skills.length === REPORT_SKILLS.length
    && new Set(skills.map(s => s?.id)).size === skills.length
    && skills.every(s => REPORT_SKILLS.includes(s?.id) && REPORT_RATINGS.includes(s.rating) && text(s.comment, 500)), 'INVALID_REPORT');
  check(Array.isArray(advice) && advice.length >= 1 && advice.length <= 3 && advice.every(a => text(a, 400)), 'INVALID_REPORT');
  const ratings = consistentRatings(Object.fromEntries(skills.map(s => [s.id, session.turnCount < 3 ? 'insufficient' : s.rating])), {passed, language});
  return {
    summary: [notice, written.trim()].filter(Boolean).join(' '), ...(notice ? {notice} : {}),
    goals: scenario.criteria.map(c => {
      const row = session.assessment.find(a => a.id === c.id);
      return {id: c.id, status: row?.status || 'missing', comment: goals.find(g => g.id === c.id).comment.trim(),
        evidence: row?.status === 'met' ? row.evidence[0]?.quote ?? null : null};
    }),
    skills: REPORT_SKILLS.map(id => {const s = skills.find(item => item.id === id); return {id, rating: ratings[id], comment: s.comment.trim()};}),
    recommendations: advice.map(a => a.trim()),
  };
}

export function replayReceipt(session, command) {
  validateCommand(command);
  const receipt = session.receipts.find(r => r.commandId === command.commandId);
  if (!receipt) return false;
  check(commandPayload(JSON.parse(receipt.payload)) === commandPayload(command), 'IDEMPOTENCY_CONFLICT');
  return true;
}

export function commandPayload(command) {
  return JSON.stringify(Object.fromEntries(Object.keys(command).sort().map(key => [key, command[key]])));
}

// Trusted server boundary: assessment comes from a validated evaluator adapter,
// never directly from a client request. Quotes prove provenance, not semantics.
export function applyCommand({scenario, session, ownerId, command, evaluation, now}) {
  authorize(session, ownerId, now);
  check(scenario.id === session.scenarioId && scenario.version === session.scenarioVersion, 'SCENARIO_VERSION_MISMATCH');
  validateCommand(command);
  if (replayReceipt(session, command)) return structuredClone(session);
  if (command.type === 'report') check(session.status === 'completed', 'SESSION_ACTIVE');
  else check(session.status === 'active', 'SESSION_ENDED');
  check(command.expectedRevision === session.revision, 'REVISION_CONFLICT');
  const next = structuredClone(session);
  if (command.type === 'report') {
    // A Live call has a transcript, and so a review, only when the learner agreed to keep it.
    const free = scenario.kind === 'free' && ['free', 'live'].includes(session.mode);
    check(scenario.levelCheck === true || free, 'UNSUPPORTED_MODE');
    check(session.turnCount > 0, 'EMPTY_LEVEL_TEST');
    check(!session.feedback?.report && !session.feedback?.review, 'REPORT_EXISTS');
    next.feedback = {...(session.feedback || feedbackFor(scenario, session, [])),
      ...(free ? {review: validateReview(session, evaluation?.review)} : {report: validateReport(scenario, session, evaluation?.report)})};
  } else if(command.type==='liveStart'){
    check(session.mode==='live'&&!session.liveStarted,'INVALID_LIVE_STATE');next.liveStarted=true;
  } else if(command.type==='liveTranscript'){
    check(session.mode==='live'&&session.liveStarted,'INVALID_LIVE_STATE');
    for(const m of command.messages){
      const existing=next.messages.find(item=>item.id===m.id);
      check(!existing||(existing.text===m.text&&existing.role===m.role&&existing.order===m.order),'IDEMPOTENCY_CONFLICT');
      check(!next.messages.some(item=>item.order===m.order&&item.id!==m.id),'INVALID_TRANSCRIPT');
      if(!existing)next.messages.push({id:m.id,role:m.role,text:m.text,order:m.order});
    }
    check(next.messages.length<=90,'SESSION_COMMAND_LIMIT');
    next.messages.sort((a,b)=>a.order-b.order);
    next.turnCount=next.messages.filter(m=>m.role==='user').length;
    next.transcriptSource='client_realtime_unverified';
  } else if (command.type === 'help') {
    check(session.mode!=='live','UNSUPPORTED_MODE');
    check(!scenario.levelCheck || command.kind==='translation','HELP_UNAVAILABLE');
    check(['hint', 'example', 'translation'].includes(command.kind), 'INVALID_HELP');
    const example = evaluation?.example;
    if (example) check(text(example.text, 300) && text(example.translation, 400), 'INVALID_AI_OUTPUT');
    next.help.push({kind: command.kind, turn: session.turnCount, commandId: command.commandId,
      ...(example ? {example: {text: example.text, translation: example.translation}} : {})});
  } else if (command.type === 'finish') {
    next.status = 'completed';
    const level=scenario.levelCheck?levelResult(scenario,next):null;
    next.outcome = {task: level?.passed?'achieved':['free','live'].includes(session.mode)?'not_applicable':'partial', reason: 'user_finished', autonomy: session.mode==='live'?'not_assessed':autonomy(next.help), language: level?.language||'not_assessed'};
    next.feedback = feedbackFor(scenario,next,next.feedback?.languageNotes || []);
  } else {
    check(session.mode!=='live','UNSUPPORTED_MODE');
    check(command.type === 'turn' && text(command.text, 1200) && ['text', 'voice'].includes(command.source), 'INVALID_TURN');
    check(text(evaluation?.reply, 1800), 'INVALID_REPLY');
    next.messages.push({id: `user:${command.commandId}`, role: 'user', text: command.text, source: command.source});
    if(scenario.levelCheck)next.languageRatings=mergeRatings(next.messages,session.languageRatings,evaluation.languageRatings,scenario.level,scenario.learningLanguage);
    next.assessment = validateAssessment(scenario, next.messages, evaluation.criteria, next.languageRatings);
    if(scenario.levelCheck){
      next.levelCheck=true;
      next.exchange=exchangeProof(next.messages,evaluation.exchange)||session.exchange||null;
    }
    // What the last assessment found missing, in the support language. An open goal without a
    // fresh note keeps its earlier one; the final screen shows it even after a manual finish.
    if(session.gaps||evaluation.gaps)next.gaps=Object.fromEntries(next.assessment.filter(c=>c.status!=='met').flatMap(c=>{
      const gap=[evaluation.gaps?.[c.id],session.gaps?.[c.id]].find(value=>text(value,200));
      return gap?[[c.id,gap]]:[];
    }));
    next.focusId=next.assessment.find(c=>c.status!=='met'&&c.id===evaluation.focusId)?.id||null;
    const notes=validateLanguageNotes(evaluation.languageNotes ?? [],next.messages);
    const retained=(session.feedback?.languageNotes||[]).filter(old=>!notes.some(n=>n.messageId===old.messageId&&n.quote===old.quote));
    next.feedback = feedbackFor(scenario,next,[...retained,...notes].slice(session.mode==='free'?-NOTES_LIMIT*30:-12));
    const coach=groundedCoach(next.messages,evaluation.coach);
    if(coach)next.feedback.coach=coach;
    if (session.mode === 'free' && !session.memory?.disabled && evaluation.memory) {
      const learned = evaluation.memory;
      check(Array.isArray(learned.notes) && learned.notes.length <= 2 && learned.notes.every(note => text(note, 240))
        && typeof learned.level === 'string' && learned.level.length <= 300, 'INVALID_AI_OUTPUT');
      // A model-generated paraphrase cannot become a durable personal fact.
      const prior = readMemory(session.memory, now) || {notes: [], level: ''};
      const fresh = [...new Set(learned.notes.map(note => note.trim()).filter(note =>
        command.source === 'text' && command.text.trim() === note && hobbyPreference(note)))];
      const kept = prior.notes.filter(old => !fresh.some(note => note.toLowerCase() === old.text.toLowerCase()));
      const profile = next.messages.filter(m => m.role === 'user').length >= 2 && safeProfile(learned.level.trim());
      // When the corrections could not be written, nothing is known about this answer.
      const patterns = storedPatterns(session, now);
      next.patterns = evaluation.notesFailed ? patterns : countPatterns(patterns, notes.map(note => note.kind), evaluation.practisedRight ? practisedKind(session) : undefined, now);
      next.memory = {...prior, notes: [...kept, ...fresh.map(note => ({text: note, updatedAt: now}))].slice(-8),
        ...(profile ? {level: profile, levelUpdatedAt: now} : {})};
    }
    if (evaluation.provenance) {
      check(text(evaluation.provenance.model,160) && text(evaluation.provenance.policyVersion,80), 'INVALID_EVALUATOR');
      next.evaluator = {model:evaluation.provenance.model,policyVersion:evaluation.provenance.policyVersion};
    }
    const {transition,recovering,spent} = assessmentDisposition(scenario,next,next.assessment);
    if (recovering) next.languageChances = (session.languageChances || 0) + 1;
    if (transition) next.state = transition.to;
    next.turnCount++;
    next.messages.push({id: `assistant:${command.commandId}`, role: 'assistant', text: evaluation.reply});
    if (transition?.terminal || spent || next.turnCount >= scenario.maxTurns) {
      next.status = 'completed';
      const level=scenario.levelCheck?levelResult(scenario,next):null;
      next.outcome = {task: session.mode==='free'?'not_applicable':(level ? level.passed : transition?.terminal) ? 'achieved' : 'partial',
        reason: transition?.terminal ? 'criteria_met' : spent ? 'language_level' : 'turn_limit',
        autonomy: autonomy(next.help), language: level?.language||'not_assessed'};
    }
  }
  next.revision++;
  next.receipts.push({commandId: command.commandId, payload: commandPayload(command)});
  check(next.receipts.length <= 100, 'SESSION_COMMAND_LIMIT');
  return next;
}

// Why a finished level test was not passed, most useful reason first.
function levelView(session) {
  const met = session.assessment.filter(c => c.status === 'met').length, enough = met >= levelTestPassMark(session.assessment.length);
  const passed = session.outcome.task === 'achieved', language = session.outcome.language;
  return {passed, language, reason: passed ? null : language === 'other_language' ? language
    : !interactionReady(session.messages, session.exchange) ? 'interaction' : !enough ? 'goals'
    : languageBlocks(language) ? language : 'interaction'};
}
export function sessionView(session) {
  const level = session.levelCheck && session.outcome ? levelView(session) : null;
  return structuredClone({schemaVersion: 2, id: session.id, scenarioId: session.scenarioId,
    scenarioVersion: session.scenarioVersion, variantId:session.variantId, learningLanguage: session.learningLanguage,
    supportLanguage: session.supportLanguage, mode: session.mode, revision: session.revision,
    status: session.status, expiresAt: session.expiresAt, messages: session.messages,
    helpCommandIds:session.help.map(item=>item.commandId),
    // An example answers the partner's current line; it disappears once the learner replies.
    example:session.status==='active'&&session.help.findLast(item=>item.example&&item.turn===session.turnCount)?.example||null,
    // For the phone to keep, never for display.
    ...(['free','live'].includes(session.mode)?{memory:readMemory(session.memory&&{...session.memory,patterns:storedPatterns(session,Date.now())},Date.now())||null}:{}),
    ...(session.mode==='live'?{liveStarted:!!session.liveStarted,transcriptSource:session.transcriptSource||'client_realtime_unverified'}:{}),
    ...(session.focusId?{focusId:session.focusId}:{}),
    // Installed apps decide the pass themselves from the goals and interactionReady, so
    // it is also false when enough goals are met and only the language prevents a pass.
    ...(session.levelCheck?{interactionReady:interactionReady(session.messages,session.exchange)&&!(level&&languageBlocks(level.reason))}:{}),
    ...(level?{levelResult:level}:{}),
    criteria: session.assessment.map(c => ({id: c.id, status: c.status})), outcome: session.outcome,
    feedback: session.status === 'completed' || session.mode==='free' ? session.feedback || null : null});
}
