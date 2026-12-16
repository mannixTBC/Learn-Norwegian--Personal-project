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
      return 'A fare question alone is goal-2 only. Never supply the destination for the passenger. Get the destination before quoting a fare. Stating the destination is not consent. Goal-3 needs a later acceptance of a fare actually quoted for that trip. A refusal of the ride contradicts goal-3. A later explicit instruction to drive at the previously offered fare replaces the refusal even without saying “I changed my mind”. Cite the original fare, not the acknowledgment of refusal. Do not start driving until closing.';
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

// After a refusal the immediately preceding message may only acknowledge it.
// An explicit new booking can still accept an earlier, verified fare. A bare
// "ja" after that acknowledgement is not sufficient to reinstate the trip.
const fareWords=s=>s.toLowerCase().replace(/\bhundre og åtti\b/gu,'180')
  .replace(/\bhundre og tjue\b/gu,'120').replace(/[.,!]/gu,' ').replace(/\s+/gu,' ').trim();
const quotedPrice=s=>fareWords(s).match(/\b(\d+) (?:kr|kroner)\b/u)?.[1];
function renewedBooking(scenario,session,latest){
  const match=/^(?:jeg har ombestemt meg )?(?:ja (?:takk )?)?kjør (?:meg |oss )?til sentralstasjonen for (\d+) (?:kr|kroner)(?: takk)?$/u.exec(fareWords(latest.text));
  if(!match)return null;
  const variant=scenario.variants.find(v=>v.id===session.variantId);
  const expected=variant?.facts.map(f=>f.text).join(' ').match(/\b(\d+) Norwegian kroner\b/u)?.[1];
  if(!expected)return null;
  const destination=session.assessment.find(c=>c.id==='goal-1');
  const offer=session.messages.findLast((m,i)=>m.role==='assistant' && i>0 &&
    quotedPrice(m.text)===expected && (/\bsentralstasjonen\b/u.test(fareWords(m.text)) ||
      (session.variantId==='reference' && destination.evidence.some(e=>e.messageId===session.messages[i-1].id))));
  if(!offer || offer.text.trim().length>600)return null;
  return {status:match[1]===expected?'met':'contradicted',
    evidence:[{messageId:latest.id,quote:latest.text.trim()}],context:[{messageId:offer.id,quote:offer.text.trim()}]};
}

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
    if(nb && knewDestination && hasDestination){
      const booking=renewedBooking(scenario,session,latest);
      if(booking)return {...row,...booking};
    }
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
    if(nb && status('goal-3')==='contradicted'){
      const correction=criteria.find(c=>c.id==='goal-3');
      // Only quote an actual preceding offer. Never invent a cheaper ride.
      const price=quotedPrice(correction.context[0]?.quote||'');
      const proposed=quotedPrice(line);
      if(price && proposed && price!==proposed && correction.evidence.some(ref=>ref.quote===line.trim())){
        return {reply:'Turen koster cirka '+price+' kroner. Passer det?',focusId:'goal-3'};
      }
    }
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

// A first sentence can be spoken early only if it does not depend on scoring.
// Keep prices, promises, corrections of the user and decisions in the assessed
// reply. Taxi and appointment handling have stricter rules and no speculative lead.
export function earlyPractice(scenario,session,line){
  const nb=scenario.learningLanguage==='nb',id=scenario.familyId;
  const clean=line.trim();
  if(id==='v2-taxi-station'){
    if(!nb)return {guarded:true};
    const known=session.assessment.some(c=>c.id==='goal-1'&&c.status==='met');
    if(!known&&/^(?:hei[!,.\s]+)?(?:hvor mye koster (?:turen|det)|hva koster turen)[?.!]*$/iu.test(clean))
      return {guarded:true,lead:destinations.nb};
    if(known&&declinesRide.test(clean))return {guarded:true,lead:'Det er helt i orden. Si fra hvis du trenger hjelp.'};
    if(!known&&/^(?:til |jeg (?:vil|skal) til )sentralstasjonen[.,!\s]*(?:takk)?[.!]*$/iu.test(clean)){
      if(session.variantId==='complication')return {guarded:true,lead:'Til busstasjonen, sa du?'};
      return {guarded:true,lead:'Til sentralstasjonen, ja.'};
    }
    if(/^(?:nei[.,!\s]+)?(?:jeg (?:sa|mente) |til )?sentralstasjonen[.,!\s]*(?:ikke busstasjonen)?[.!]*$/iu.test(clean)
        && /\bbusstasjonen\b/iu.test(session.messages.at(-1)?.text||''))return {guarded:true,lead:'Å, du mente sentralstasjonen.'};
    if(known){
      const booking=renewedBooking(scenario,session,{id:'pending',text:clean});
      const priorPrice=booking&&quotedPrice(booking.context[0].quote);
      if(priorPrice){
        if(booking.status==='contradicted')return {guarded:true,lead:'Turen koster cirka '+priorPrice+' kroner.'};
        return {guarded:true,lead:'Til sentralstasjonen for cirka '+priorPrice+' kroner.'};
      }
    }
    return {guarded:true};
  }
  if(id==='v2-task-a2'){
    if(nb&&!session.assessment.some(c=>c.id==='goal-1'&&c.status==='met')&&/^(?:ja[.,!\s]*)?tirsdag (?:er (?:perfekt|greit)|passer(?: (?:bra|fint|meg))?)[.!,\s]*$/iu.test(clean))
      return {guarded:true,lead:'Fint. Vil du beholde møtet på tirsdag eller flytte det?'};
    return {guarded:true};
  }
  if(id==='v2-study-partner'&&nb){
    if(languageQuestion.test(clean))return {lead:'Jeg lærer norsk.'};
    if(/^jeg lærer (?:også )?norsk[.,!\s]/iu.test(clean)&&session.messages.some(m=>m.role==='assistant'&&/\blærer (?:også )?norsk\b/iu.test(m.text)))
      return {lead:'Så hyggelig at vi lærer samme språk!'};
  }
  // A correction must not get a guess based on a stale order or an old offer.
  if(nb&&/^(?:nei|vent|unnskyld|beklager|jeg mente)\b/iu.test(clean))return {guarded:true};
  if(session.variantId==='complication')return {guarded:true};
  return {};
}
