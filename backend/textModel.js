'use strict';
const {active} = require('./providers/config');
// Keep speech synthesis and realtime audio models separate from tutor logic.
// kind is the task: reply (the conversations), chat (the lessons) or feedback.
function textModelSettings(kind = 'chat') {
  const chosen = active(kind);
  if (chosen.name !== 'openai') return {model:chosen.model};
  const model = chosen.model || process.env[kind === 'feedback' ? 'OPENAI_VOICE_FEEDBACK_MODEL' : 'OPENAI_CHAT_MODEL'] || 'gpt-6-luna';
  return {model, ...(model === 'gpt-6-luna' || model.startsWith('gpt-6-luna-') ? {reasoning_effort:'none'} : {})};
}
// The conversations also have settings that fit only the models chosen for them in the
// OPENAI_SCENARIO_* variables. Another model does every part of the conversation itself.
function conversationSettings() {
  const own = process.env.CONVERSATION_V2_SPLIT_REPLY!=='false', lead = process.env.CONVERSATION_V2_LEAD==='true';
  const chosen = active('reply'), settings = {...textModelSettings('reply'),splitReply:own,leadField:lead};
  if (chosen.name !== 'openai') return settings;
  const tier = process.env.OPENAI_SCENARIO_STREAM_TIER;
  return {...settings,streamTier:['priority','fast'].includes(tier)?tier:undefined,warmOnOpen:process.env.CONVERSATION_V2_WARM==='true',
    ...(chosen.model?{}:{streamModel:process.env.OPENAI_SCENARIO_STREAM_MODEL||'gpt-4.1-mini',leadModel:process.env.OPENAI_SCENARIO_LEAD_MODEL||undefined})};
}
module.exports = {textModelSettings,conversationSettings};
