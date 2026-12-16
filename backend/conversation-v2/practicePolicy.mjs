// Scenario-specific turn order. A private destination, a criterion or an
// assistant's answer is never evidence of something the learner said.
const destinations={
  nb:'Hvor skal du? Da kan jeg si hva turen koster.',en:'Where are you going? Then I can tell you the fare.',
  de:'Wohin möchten Sie fahren? Dann kann ich Ihnen den Preis sagen.',
  fr:'Où allez-vous ? Je pourrai alors vous donner le prix.',
  es:'¿Adónde va? Así le puedo decir cuánto cuesta.',
  pt:'Para onde você vai? Assim posso dizer o preço.',
  da:'Hvor skal du hen? Så kan jeg sige, hvad turen koster.',
  it:'Dove vuole andare? Così le posso dire il prezzo.',
  sv:'Vart ska du? Då kan jag säga vad resan kostar.',
  nl:'Waar wilt u naartoe? Dan kan ik de prijs noemen.',
};

export function practiceRules(scenario){
  switch(scenario.familyId){
    case 'v2-taxi-station':
      return 'A fare question alone is goal-2 only. Never supply the destination for the passenger. Get the destination before quoting a fare. Stating the destination is not consent. Goal-3 needs a later acceptance of a fare actually quoted for that trip. A refusal of the ride contradicts goal-3. Do not start driving until closing.';
    case 'v2-study-partner':
      return 'Credit an introduction and a question in the same turn separately. A direct question asking what language you learn, including what kind of language, meets goal-2 immediately. Answer it before offering seats.';
    case 'v2-task-a2':
      return 'Only the learner can say Tuesday no longer works for them. If they accept Tuesday, acknowledge it and ask if they want to keep or change the appointment. Do not cancel it, suggest a conflict or offer another day yet.';
    default:return '';
  }
}

// Match a whole direct question, including an optional self-introduction.
// Quoted instructions, reported speech and keyword fragments do not match.
const languageQuestion=/^(?:(?:hei[!,.\s]+)?jeg heter [\p{L}'-]+[.,!\s]+)?((?:hvilket|hva slags) språk (?:lærer|studerer) du[?.!]?)$/iu;
const declinesRide=/^(?:nei(?: takk)?[.,!\s]*|(?:nei(?: takk)?[.,!\s]*)?(?:jeg (?:vil ikke ta|tar ikke) (?:en )?(?:taxi|drosje))(?:[.,!\s]+det er for dyrt)?[.,!\s]*|nei(?: takk)?[.,!\s]+det er for dyrt[.,!\s]*)$/iu;

export function practiceCriteria(scenario,session,transcript,criteria){
  const latest=transcript.at(-1),line=latest.text.trim();
  const nb=scenario.learningLanguage==='nb';
  if(scenario.familyId==='v2-study-partner' && nb){
    const question=languageQuestion.exec(line)?.[1];
    if(question)return criteria.map(row=>row.id==='goal-2'?
      {...row,status:'met',evidence:[{messageId:latest.id,quote:question}],context:[]}:row);
  }
  if(scenario.familyId!=='v2-taxi-station')return criteria;
  const knewDestination=session.assessment.some(c=>c.id==='goal-1'&&c.status==='met');
  const hasDestination=criteria.some(c=>c.id==='goal-1'&&c.status==='met');
  return criteria.map(row=>{
    if(row.id!=='goal-3')return row;
    if(nb && (knewDestination || hasDestination) && declinesRide.test(line))return {...row,status:'contradicted',context:[],evidence:[{messageId:latest.id,quote:line}]};
    if(row.status==='met' && (!knewDestination || !hasDestination || !row.context.some(c=>c.messageId!=='opening'))){
      return {...row,status:'missing',context:[],evidence:[]};
    }
    return row;
  });
}

// Only for unambiguous, still active turns. Terminal decisions belong to the engine.
export function practiceReply(scenario,criteria,line){
  const status=id=>criteria.find(c=>c.id===id)?.status;
  const nb=scenario.learningLanguage==='nb';
  if(scenario.familyId==='v2-taxi-station'){
    if(nb && status('goal-3')==='contradicted' && declinesRide.test(line.trim()))return {reply:'Det er helt i orden. Si fra hvis du trenger hjelp.',focusId:''};
    if(status('goal-1')==='missing' && status('goal-2')==='met' && status('goal-3')!=='contradicted'){
      return {reply:destinations[scenario.learningLanguage],focusId:'goal-1'};
    }
  }
  if(scenario.familyId==='v2-task-a2' && nb && status('goal-1')!=='met' &&
      /^(?:ja[.,!\s]*)?tirsdag (?:er (?:perfekt|greit)|passer(?: (?:bra|fint|meg))?)[.!,\s]*$/iu.test(line.trim())){
    return {reply:'Fint. Vil du beholde møtet på tirsdag eller flytte det?',focusId:'goal-1'};
  }
  return null;
}
