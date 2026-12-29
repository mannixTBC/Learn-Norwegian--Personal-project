// Tells an article, gender, case or preposition slip in an otherwise complete sentence
// ("die Raum > der Raum", "ringe til resepsjon > ringe resepsjonen") from a mistake that
// makes a sentence telegraphic: a verb left uninflected or left out. Only the closed
// word classes are listed, without diacritics; anything else is not a slip.
const closed={
 nb:'en ei et den det de denne dette disse min mi mitt mine din di ditt dine sin si sitt sine i pa til fra med av for om ved hos under over mellom etter mot uten a',
 da:'en et den det de denne dette disse min mit mine din dit dine sin sit sine i pa til fra med af for om ved hos under over mellem efter mod uden at',
 sv:'en ett den det de denna detta dessa min mitt mina din ditt dina sin sitt sina i pa till fran med av for om vid hos under over mellan efter mot utan att',
 de:'der die das den dem des ein eine einen einem einer eines kein keine keinen keinem keiner mein meine meinen meinem meiner dein deine deinen deinem deiner sein seine seinen seinem ihr ihre ihren ihrem ihrer unser unsere unseren unserem dieser diese dieses diesen diesem in im ins an am ans auf aus bei beim mit nach von vom zu zum zur uber um fur gegen ohne vor hinter unter neben zwischen seit',
 nl:'de het een deze dit die dat mijn jouw je zijn haar ons onze in op aan uit bij met naar van voor om over onder tussen tegen door zonder te',
 en:'a an the this that these those my your his her our their in on at to of for from with by about into under over between without',
 es:'el la los las un una unos unas este esta estos estas ese esa mi mis tu tus su sus nuestro nuestra a al de del en con por para sin sobre entre hasta desde',
 pt:'o a os as um uma uns umas este esta esse essa meu minha meus minhas teu tua seu sua seus suas ao aos no na nos nas do da dos das num numa pelo pela de em com por para sem sobre entre ate desde',
 fr:'le la les l un une des du de d ce cet cette ces mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs a au aux en dans sur sous avec pour par sans entre chez vers depuis',
 it:'il lo la i gli le l un uno una questo questa questi queste mio mia miei mie tuo tua tuoi tue suo sua a al allo alla ai agli alle di del dello della dei degli delle da dal dalla in nel nello nella nei nelle su sul sulla con per tra fra senza',
};
const sets=Object.fromEntries(Object.entries(closed).map(([language,words])=>[language,new Set(words.split(' '))]));
const wordsOf=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().match(/\p{L}+/gu)||[];
// The words of a that b does not have, counting repetitions.
const without=(a,b)=>{const rest=[...b];return a.filter(word=>{const at=rest.indexOf(word);if(at<0)return true;rest.splice(at,1);return false;});};
// Scandinavian nouns carry the definite article as an ending: rom, rommet; resepsjon,
// resepsjonen. Infinitives end in a vowel, so verb forms never match.
const definite=(a,b)=>{const [short,long]=a.length<b.length?[a,b]:[b,a];
  return /[^aeiouy]$/u.test(short)&&long.startsWith(short)&&/^(?:[^aeiouy]?e[nt])$/u.test(long.slice(short.length));};
export function smallSlip(wrong,right,course){
  const list=sets[course];
  if(!list)return false;
  const a=wordsOf(wrong),b=wordsOf(right);
  let gone=without(a,b),added=without(b,a);
  if(!gone.length&&!added.length)return a.length>1; // Only the order differs.
  if(['nb','da','sv'].includes(course))gone=gone.filter(word=>{const at=added.findIndex(other=>definite(word,other));if(at<0)return true;added.splice(at,1);return false;});
  return [...gone,...added].every(word=>list.has(word));
}
