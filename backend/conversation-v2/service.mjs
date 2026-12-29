import {check, ConversationError} from './contract.mjs';
import {applyCommand, authorize, createSession, replayReceipt, sessionView, validateCommand} from './engine.mjs';

// Development/test adapter only. Production requires durable atomic compare-and-swap.
export function createMemoryRepository() {
  const rows = new Map();
  return {
    async insert(session) { check(!rows.has(session.id), 'SESSION_EXISTS'); rows.set(session.id, structuredClone(session)); },
    async read(id) { return rows.has(id) ? structuredClone(rows.get(id)) : null; },
    async compareAndSwap(id, revision, next) {
      check(rows.get(id)?.revision === revision, 'REVISION_CONFLICT');
      rows.set(id, structuredClone(next));
    },
  };
}

// Equal JSON values, whatever the order of their keys (the database reorders them).
const same = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
};

export function createConversationService({enabled = false, repository, catalog, evaluate, clock = Date.now, evaluationTimeoutMs = 30000, earlyEvaluation = false}) {
  check(Number.isInteger(evaluationTimeoutMs) && evaluationTimeoutMs > 0 && evaluationTimeoutMs <= 30000, 'INVALID_TIMEOUT');
  const gate = () => check(enabled === true, 'V2_DISABLED');
  const definition = s => {
    const result = catalog.find(c => c.id === s.scenarioId && c.version === s.scenarioVersion);
    check(result, 'SCENARIO_VERSION_UNAVAILABLE'); return result;
  };
  async function read(id, ownerId) {
    gate(); const session = await repository.read(id, ownerId); authorize(session, ownerId, clock()); return session;
  }
  return {
    async start({ownerId, sessionId, scenarioId, scenarioVersion, supportLanguage, mode, variantId, memory}) {
      gate();
      const scenario = definition({scenarioId, scenarioVersion});
      const session = createSession({scenario, ownerId, sessionId, supportLanguage, mode, variantId, memory, now: clock()});
      await repository.insert(session); return sessionView(session);
    },
    async resume(id, ownerId) { return sessionView(await read(id, ownerId)); },
    async delete(id, ownerId) {
      gate(); check(typeof repository.delete === 'function', 'DELETE_UNAVAILABLE');
      // The durable repository checks owner even for expired sessions.
      return repository.delete(id, ownerId);
    },
    async dispatch(id, ownerId, command, beforeDispatch, stream) {
      let session = await read(id, ownerId);
      stream?.mark?.('read');
      validateCommand(command);
      // Authorize even replays. Only the owner-checked snapshot may select a trial.
      if (beforeDispatch) await beforeDispatch(session, definition(session));
      stream?.mark?.('gate');
      if (replayReceipt(session, command)) return sessionView(session);
      const report = command.type === 'report';
      // The final report is written once; asking again returns it without a new call.
      if (report && session.status === 'completed' && (session.feedback?.report || session.feedback?.review)) return sessionView(session);
      if (report) check(session.status === 'completed', 'SESSION_ACTIVE');
      else check(session.status === 'active', 'SESSION_ENDED');
      check(command.expectedRevision === session.revision, 'REVISION_CONFLICT');
      check(session.receipts.length < 100, 'SESSION_COMMAND_LIMIT');
      const scenario = definition(session);
      check(!(scenario.levelCheck&&command.type==='help'&&command.kind!=='translation'),'HELP_UNAVAILABLE');
      // A final level test gets its report, a free conversation with replies its review.
      check(!report || scenario.levelCheck === true || scenario.kind === 'free' && ['free', 'live'].includes(session.mode) && session.turnCount > 0, 'UNSUPPORTED_MODE');
      if (report) check(session.turnCount > 0, 'EMPTY_LEVEL_TEST');
      let lease, begun;
      if (repository.reserve) {
        // A streamed turn may begin its evaluation on the session just read while
        // the reservation is still being made. It is told when the turn is admitted
        // and shows nothing before that; it is kept only if the reservation returns
        // that very session, and stopped if the turn is refused or was already saved.
        if (earlyEvaluation && stream && command.type === 'turn' && !scenario.levelCheck
          && session.mode !== 'live' && typeof evaluate === 'function') {
          const reserving = Promise.resolve().then(() => repository.reserve(id, ownerId, command));
          const read = session;
          const admitted = reserving.then(found => {
            stream.mark?.('reserve');
            check(!found.replay && (!found.snapshot || same(found.snapshot, read)), 'EARLY_EVALUATION_UNUSED');
          });
          admitted.catch(() => {});
          const hold = name => (...args) => {admitted.then(() => stream[name]?.(...args), () => {});};
          const held = {...stream, preview: hold('preview'), anticipate: hold('anticipate'), start: hold('start'),
            more: hold('more'), finishSpeech: hold('finishSpeech')};
          const controller = new AbortController(); let timer;
          const work = Promise.race([
            Promise.resolve().then(() => evaluate({scenario: structuredClone(scenario), session: structuredClone(session),
              command: structuredClone(command), signal: controller.signal, stream: held, admitted})),
            new Promise((_, reject) => {timer = setTimeout(() => {controller.abort(); reject(new ConversationError('EVALUATION_TIMEOUT'));}, evaluationTimeoutMs);}),
          ]).finally(() => clearTimeout(timer));
          work.catch(() => {});
          const stop = async () => {controller.abort(); await work.catch(() => {});};
          try {lease = await reserving;}
          catch (error) {await stop(); throw error;}
          if (lease.replay || (lease.snapshot && !same(lease.snapshot, read))) {await stop(); stream.mark?.('redo');}
          else begun = work;
        } else {
          lease = await repository.reserve(id, ownerId, command);
          stream?.mark?.('reserve');
        }
        if (lease.replay) return sessionView(lease.snapshot);
        // An explicit memory reset can land between read and reserve without
        // changing the transcript revision. Only use the reserved snapshot.
        if (lease.snapshot) session = lease.snapshot;
      }
      try {
        let evaluation;
        // An example sentence is generated under the same lease and quota as a turn.
        const example = command.type === 'help' && command.kind === 'example';
        if (begun) evaluation = await begun;
        else if (command.type === 'turn' || example || report) {
          check((session.mode!=='live' || report) && !(example && scenario.kind==='free'),'UNSUPPORTED_MODE');
          check(typeof evaluate === 'function', 'EVALUATOR_UNAVAILABLE');
          const controller = new AbortController(); let timer;
          const task = example ? {task: 'example'} : report ? {task: 'report'} :
            stream && !scenario.levelCheck ? {stream} : {};
          try {
            evaluation = await Promise.race([
              Promise.resolve().then(() => evaluate({scenario: structuredClone(scenario), session: structuredClone(session), command: structuredClone(command), signal: controller.signal, ...task})),
              new Promise((_, reject) => {timer = setTimeout(() => {controller.abort(); reject(new ConversationError('EVALUATION_TIMEOUT'));}, evaluationTimeoutMs);}),
            ]);
          } finally {clearTimeout(timer);}
        }
        const next = applyCommand({scenario, session, ownerId, command, evaluation, now: clock()});
        try {
          if (lease) {
            await repository.commit(id, ownerId, session.revision, next, lease.token);
            if (repository.commitReleasesLease) lease = undefined;
          }
          else await repository.compareAndSwap(id, session.revision, next);
        }
        catch (error) {
          if (error.code !== 'REVISION_CONFLICT') throw error;
          const latest = await read(id, ownerId);
          if (replayReceipt(latest, command)) return sessionView(latest);
          throw error;
        }
        return sessionView(next);
      } finally {
        // Fenced release cannot erase a newer worker's reservation. Release failure
        // must not replace a committed response or a useful provider error.
        if (lease) await repository.release(id, ownerId, lease.token).catch(() => {});
      }
    },
  };
}
