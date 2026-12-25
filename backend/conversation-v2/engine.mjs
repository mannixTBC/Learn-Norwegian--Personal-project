import {validateReview} from './review.mjs';
import {hobbyPreference,safeProfile} from './memoryPolicy.mjs';
import {assent,exchangeProof,interactionReady,groundedCoach} from './pedagogy.mjs';
import {check, text, validateScenario} from './contract.mjs';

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
// note on how they actually spoke. Neither is shown in the chat.
const MEMORY_AGE = 90 * 24 * 60 * 60 * 1000;
export function readMemory(value, now) {
  if (value === undefined || value === null) return undefined;
  if(value?.disabled===true)return {disabled:true,notes:[],level:''};
  check(typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => ['notes', 'level', 'levelUpdatedAt'].includes(key)), 'INVALID_MEMORY');
  const notes = value.notes ?? [], level = value.level ?? '';
  check(Array.isArray(notes) && notes.length <= 8 && notes.every(note => note && typeof note === 'object'
    && Object.keys(note).every(key => ['text', 'updatedAt'].includes(key)) && text(note.text, 240) && Number.isSafeInteger(note.updatedAt)), 'INVALID_MEMORY');
  check(typeof level === 'string' && level.length <= 300, 'INVALID_MEMORY');
  const stamp = value.levelUpdatedAt;
  const recent = safeProfile(level.trim()) && Number.isSafeInteger(stamp) && stamp <= now && now - stamp < MEMORY_AGE;
  return {notes: notes.filter(note => hobbyPreference(note.text) && note.updatedAt <= now && now - note.updatedAt < MEMORY_AGE).map(note => ({text: note.text.trim(), updatedAt: note.updatedAt})), level: recent ? level.trim() : '', ...(recent ? {levelUpdatedAt: stamp} : {})};
}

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
  return {schemaVersion: 2, id: sessionId, ownerId, scenarioId: scenario.id, scenarioVersion: scenario.version,
    ...(scenario.levelCheck?{levelCheck:true}:{}),
    learningLanguage: scenario.learningLanguage, supportLanguage, mode, variantId, revision: 0,
    state: scenario.initialState, status: 'active', expiresAt: now + ttlMs, turnCount: 0,
    messages: mode==='live'?[]:[{id: 'opening', role: 'assistant', text: variant.openings ? pick(variant.openings, sessionId) : variant.opening}], help: [],
    assessment: scenario.criteria.map(c => ({id: c.id, status: 'missing', evidence: [], context: []})),
    receipts: [], outcome: null, ...(remembered ? {memory: remembered} : {})};
}

export function authorize(session, ownerId, now) {
  check(session?.schemaVersion === 2 && session.ownerId === ownerId, 'SESSION_NOT_FOUND');
  check(Number.isSafeInteger(now), 'INVALID_CLOCK');
  check(now < session.expiresAt, 'SESSION_EXPIRED');
}

export function validateAssessment(scenario, messages, rows) {
  check(Array.isArray(rows) && rows.length === scenario.criteria.length, 'INVALID_ASSESSMENT');
  check(new Set(rows.map(r => r?.id)).size === rows.length, 'INVALID_ASSESSMENT');
  for (const criterion of scenario.criteria) {
    const row = rows.find(r => r?.id === criterion.id);
    check(row && ['met', 'missing', 'contradicted'].includes(row.status), 'INVALID_ASSESSMENT');
    for (const [key, role] of [['evidence', 'user'], ['context', 'assistant']]) {
      check(Array.isArray(row[key]) && row[key].length <= 3, 'INVALID_EVIDENCE');
      for (const ref of row[key]) {
        const message = messages.find(m => m.id === ref?.messageId);
        check(message?.role === role && text(ref.quote, 600) && ref.quote === ref.quote.trim() && message.text.includes(ref.quote), 'INVALID_EVIDENCE');
      }
    }
    if (row.status !== 'missing') check(row.evidence.length > 0, 'MISSING_EVIDENCE');
    if (row.status !== 'missing') check(row.context.every(ctx => row.evidence.some(ev =>
      messages.findIndex(m => m.id === ctx.messageId) < messages.findIndex(m => m.id === ev.messageId))), 'MISSING_PRIOR_CONTEXT');
    if (criterion.requiresPartnerContext && row.status === 'met') {
      check(row.context.length > 0 && row.context.every(ctx => row.evidence.some(ev =>
        messages.findIndex(m => m.id === ctx.messageId) < messages.findIndex(m => m.id === ev.messageId))), 'MISSING_PRIOR_CONTEXT');
    }
  }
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
  const transition = scenario.levelCheck&&!interactionReady(session.messages,session.exchange)?undefined:scenario.transitions.find(t => t.from === session.state && t.requires.every(key => met.has(key)));
  return {transition, done: Boolean(transition?.terminal) || session.turnCount + 1 >= scenario.maxTurns};
}

export function validateLanguageNotes(notes, messages) {
  check(Array.isArray(notes) && notes.length <= 2, 'INVALID_FEEDBACK');
  return notes.map(note => {
    const message = messages.find(m => m.id === note?.messageId);
    check(message?.role === 'user' && text(note.quote,600) && note.quote === note.quote.trim()
      && message.text.includes(note.quote) && text(note.suggestion,600) && text(note.explanation,800)
      && note.suggestion.trim() !== note.quote, 'INVALID_FEEDBACK');
    return {messageId:note.messageId,quote:note.quote,suggestion:note.suggestion.trim(),explanation:note.explanation.trim()};
  });
}

function feedbackFor(scenario, session, notes) {
  const labels = scenario.locales[session.supportLanguage].criteria;
  return {language:session.supportLanguage,
    achieved:session.assessment.filter(c => c.status === 'met').map(c => ({id:c.id,label:labels[c.id]})),
    remaining:session.assessment.filter(c => c.status !== 'met').map(c => ({id:c.id,label:labels[c.id],status:c.status})),
    languageNotes:notes,...(session.feedback?.coach?{coach:session.feedback.coach}:{})};
}

// Final report of a level test (levelCheck), asked for once after the test ends.
// The model writes comments in supportLanguage; statuses and quoted evidence come
// from the server's own assessment, never from the report.
// Share of goals a final level test needs to pass. The app's result screen uses
// the same value (src/features/studio/v2/levelTest.ts in the mobile repository).
export const LEVEL_TEST_PASS_SHARE = 0.8;
export const levelTestPassMark = total => Math.max(1, Math.ceil(total * LEVEL_TEST_PASS_SHARE));
export const REPORT_SKILLS = ['vocabulary', 'grammar', 'coherence', 'register', 'interaction'];
export const REPORT_RATINGS = ['strong', 'developing', 'needs_work', 'insufficient'];
export function validateReport(scenario, session, report) {
  check(report && typeof report === 'object' && !Array.isArray(report) && text(report.summary, 900), 'INVALID_REPORT');
  const goals = report.goals, skills = report.skills, advice = report.recommendations;
  check(Array.isArray(goals) && goals.length === scenario.criteria.length
    && new Set(goals.map(g => g?.id)).size === goals.length
    && scenario.criteria.every(c => goals.some(g => g?.id === c.id && text(g.comment, 500))), 'INVALID_REPORT');
  check(Array.isArray(skills) && skills.length === REPORT_SKILLS.length
    && new Set(skills.map(s => s?.id)).size === skills.length
    && skills.every(s => REPORT_SKILLS.includes(s?.id) && REPORT_RATINGS.includes(s.rating) && text(s.comment, 500)), 'INVALID_REPORT');
  check(Array.isArray(advice) && advice.length >= 1 && advice.length <= 3 && advice.every(a => text(a, 400)), 'INVALID_REPORT');
  return {
    summary: report.summary.trim(),
    goals: scenario.criteria.map(c => {
      const row = session.assessment.find(a => a.id === c.id);
      return {id: c.id, status: row?.status || 'missing', comment: goals.find(g => g.id === c.id).comment.trim(),
        evidence: row?.status === 'met' ? row.evidence[0]?.quote ?? null : null};
    }),
    skills: REPORT_SKILLS.map(id => {const s = skills.find(item => item.id === id); return {id, rating: session.turnCount < 3 ? 'insufficient' : s.rating, comment: s.comment.trim()};}),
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
    const free = scenario.kind === 'free' && session.mode === 'free';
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
    const levelPass=scenario.levelCheck&&interactionReady(next.messages,next.exchange)&&next.assessment.filter(c=>c.status==='met').length>=levelTestPassMark(scenario.criteria.length);
    next.outcome = {task: levelPass?'achieved':['free','live'].includes(session.mode)?'not_applicable':'partial', reason: 'user_finished', autonomy: session.mode==='live'?'not_assessed':autonomy(next.help), language: 'not_assessed'};
    next.feedback = feedbackFor(scenario,next,next.feedback?.languageNotes || []);
  } else {
    check(session.mode!=='live','UNSUPPORTED_MODE');
    check(command.type === 'turn' && text(command.text, 1200) && ['text', 'voice'].includes(command.source), 'INVALID_TURN');
    check(text(evaluation?.reply, 1800), 'INVALID_REPLY');
    next.messages.push({id: `user:${command.commandId}`, role: 'user', text: command.text, source: command.source});
    next.assessment = validateAssessment(scenario, next.messages, evaluation.criteria);
    if(scenario.levelCheck){
      next.levelCheck=true;
      next.exchange=exchangeProof(next.messages,evaluation.exchange)||session.exchange||null;
    }
    next.focusId=next.assessment.find(c=>c.status!=='met'&&c.id===evaluation.focusId)?.id||null;
    const notes=validateLanguageNotes(evaluation.languageNotes ?? [],next.messages);
    const retained=(session.feedback?.languageNotes||[]).filter(old=>!notes.some(n=>n.messageId===old.messageId&&n.quote===old.quote));
    next.feedback = feedbackFor(scenario,next,[...retained,...notes].slice(session.mode==='free'?-60:-12));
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
      next.memory = {...prior, notes: [...kept, ...fresh.map(note => ({text: note, updatedAt: now}))].slice(-8),
        ...(profile ? {level: profile, levelUpdatedAt: now} : {})};
    }
    if (evaluation.provenance) {
      check(text(evaluation.provenance.model,160) && text(evaluation.provenance.policyVersion,80), 'INVALID_EVALUATOR');
      next.evaluator = {model:evaluation.provenance.model,policyVersion:evaluation.provenance.policyVersion};
    }
    const {transition} = assessmentDisposition(scenario,next,next.assessment);
    if (transition) next.state = transition.to;
    next.turnCount++;
    next.messages.push({id: `assistant:${command.commandId}`, role: 'assistant', text: evaluation.reply});
    if (transition?.terminal || next.turnCount >= scenario.maxTurns) {
      next.status = 'completed';
      next.outcome = {task: session.mode==='free'?'not_applicable':transition?.terminal || (scenario.levelCheck&&interactionReady(next.messages,next.exchange)&&next.assessment.filter(c=>c.status==='met').length>=levelTestPassMark(scenario.criteria.length)) ? 'achieved' : 'partial',
        reason: transition?.terminal ? 'criteria_met' : 'turn_limit',
        autonomy: autonomy(next.help), language: 'not_assessed'};
    }
  }
  next.revision++;
  next.receipts.push({commandId: command.commandId, payload: commandPayload(command)});
  check(next.receipts.length <= 100, 'SESSION_COMMAND_LIMIT');
  return next;
}

export function sessionView(session) {
  return structuredClone({schemaVersion: 2, id: session.id, scenarioId: session.scenarioId,
    scenarioVersion: session.scenarioVersion, variantId:session.variantId, learningLanguage: session.learningLanguage,
    supportLanguage: session.supportLanguage, mode: session.mode, revision: session.revision,
    status: session.status, expiresAt: session.expiresAt, messages: session.messages,
    helpCommandIds:session.help.map(item=>item.commandId),
    // An example answers the partner's current line; it disappears once the learner replies.
    example:session.status==='active'&&session.help.findLast(item=>item.example&&item.turn===session.turnCount)?.example||null,
    // For the phone to keep, never for display.
    ...(['free','live'].includes(session.mode)?{memory:readMemory(session.memory,Date.now())||null}:{}),
    ...(session.mode==='live'?{liveStarted:!!session.liveStarted,transcriptSource:session.transcriptSource||'client_realtime_unverified'}:{}),
    ...(session.focusId?{focusId:session.focusId}:{}),
    ...(session.levelCheck?{interactionReady:interactionReady(session.messages,session.exchange)}:{}),
    criteria: session.assessment.map(c => ({id: c.id, status: c.status})), outcome: session.outcome,
    feedback: session.status === 'completed' || session.mode==='free' ? session.feedback || null : null});
}
