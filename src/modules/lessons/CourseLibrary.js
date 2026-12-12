import React, {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {supabase} from '../../services/supabaseClient';
import {decodeCourseLevel} from '../../data/courseRepository.js';
import {useAuth} from '../auth/AuthContext';
import catalog from '../../data/web-courses.json';
import './CourseLibrary.css';

const titles={nb:'Norvegiană',sv:'Suedeză',da:'Daneză',de:'Germană',en:'Engleză',es:'Spaniolă',fr:'Franceză',it:'Italiană',nl:'Olandeză',pt:'Portugheză braziliană'};
const list=items=><ul>{items?.map((item,i)=><li key={i}>{item}</li>)}</ul>;
function Examples({lines,language,dialogue=false}){
  return lines.map((line,i)=>{
    if(typeof line==='string')return <p className="cl-item" key={i} dir="auto">{line}</p>;
    if(!Array.isArray(line))return null;
    const [speaker,phrase,meaning,example,translation]=dialogue?line:[null,...line];
    return <div className="cl-item" key={i}>
      <strong lang={language} dir="auto">{speaker&&`${speaker} · `}{phrase}</strong>
      <span dir="auto">{meaning}</span>
      {example&&<span lang={language} dir="auto">{example}</span>}
      {translation&&<small dir="auto">{translation}</small>}
    </div>;
  });
}

export function LessonReader({lesson,language,support}) {
  const {grammar,reading,production}=lesson;
  return <div lang={support} dir={support==='ar'?'rtl':'ltr'}>
    <h2>{lesson.title}</h2>
    {list(lesson.objectives)}
    <details open><summary lang="ro">Dialog</summary>
      <Examples lines={lesson.bridgeDialogue||[]} language={language} dialogue/>
      <Examples lines={lesson.dialogue} language={language} dialogue/>
    </details>
    <details><summary lang="ro">Vocabular</summary><Examples lines={lesson.vocabulary} language={language}/></details>
    {grammar&&<details><summary lang="ro">Gramatică</summary>
      <h3>{grammar.title}</h3><p>{grammar.rule}</p>
      {Array.isArray(grammar.examples)&&<Examples lines={grammar.examples} language={language}/>}
      {typeof grammar.wrong==='string'&&typeof grammar.correct==='string'&&
        <p lang={language} dir="auto"><del>{grammar.wrong}</del> → <strong>{grammar.correct}</strong></p>}
      {typeof grammar.explanation==='string'&&<p>{grammar.explanation}</p>}
    </details>}
    {reading?.text&&<details><summary lang="ro">Lectură</summary>
      <h3 dir="auto" lang={language}>{reading.title}</h3><p dir="auto" lang={language}>{reading.text}</p>
      {typeof reading.translation==='string'&&<p>{reading.translation}</p>}
    </details>}
    <details><summary lang="ro">Exerciții cu răspunsuri</summary>
      {lesson.exercises.map((e,i)=><div key={i} className="cl-item">
        <strong>{i+1}. {e.prompt}</strong>
        {e.instruction&&<p>{e.instruction}</p>}
        {e.sentence&&<p lang={language} dir="auto">{e.sentence}</p>}
        {e.options&&list(e.options)}
        {e.words&&<p lang={language} dir="auto">{e.words.join(' · ')}</p>}
        <details><summary lang="ro">Arată răspunsul</summary>
          <p lang={language} dir="auto"><strong>{e.answerSentence||e.options?.[e.answer]||String(e.answer)}</strong></p>
          {e.translation&&<p>{e.translation}</p>}<p>{e.explanation}</p>
        </details>
      </div>)}
    </details>
    <details><summary lang="ro">Conversație și scriere</summary>
      <Examples lines={lesson.conversationPrompts||[]} language={language}/>
      <p>{production?.speakingPrompt}</p><p>{production?.writingPrompt}</p>{list(production?.criteria)}
    </details>
  </div>;
}

export default function CourseLibrary(){
  const {user}=useAuth();
  const [language,setLanguage]=useState('nb'),[support,setSupport]=useState('ro'),[level,setLevel]=useState('A1');
  const [page,setPage]=useState(0),[attempt,setAttempt]=useState(0),[result,setResult]=useState(null);
  const article=useRef(null);
  const manifest=catalog.courses.find(c=>c.learningLanguage===language);
  const key=[user?.id,language,support,level,attempt].join(':');
  const current=result?.key===key?result:null;
  const lessons=current?.data?.lessons;
  const lesson=lessons?.[page];
  useEffect(()=>{
    if(!user||user.isGuest||!supabase)return;
    const abort=new AbortController();
    const timer=setTimeout(()=>abort.abort(),20000);
    let mounted=true;
    async function load(){
      try{
        const {data,error}=await supabase.rpc('nl_course_level',{p_course_id:manifest.courseId,
          p_version:manifest.version,p_level:level,p_support_language:support}).abortSignal(abort.signal);
        if(error)throw error;
        const decoded=decodeCourseLevel(data,manifest,level,support);
        if(mounted)setResult({key,data:decoded});
      }catch{
        if(mounted)setResult({key,error:true});
      }finally{clearTimeout(timer);}
    }
    void load();
    return()=>{mounted=false;clearTimeout(timer);abort.abort();};
  },[user?.id,user?.isGuest,key,manifest,level,support]);
  function selectLanguage(next){
    const item=catalog.courses.find(c=>c.learningLanguage===next);
    if(!item.support.includes(support))setSupport('ro');
    setLanguage(next);setPage(0);
  }
  function selectLesson(i){
    setPage(i);
    article.current?.focus({preventScroll:true});
    article.current?.scrollIntoView({block:'start'});
  }
  if(!user||user.isGuest||!supabase)return <section className="course-library"><h1>Cursuri</h1>
    <p>Conectează-te cu un cont NordLingo pentru a deschide cursurile online.</p><Link to="/autentificare?redirect=/cursuri">Autentificare</Link></section>;
  return <section className="course-library">
    <h1>Cursuri</h1>
    <p>Alege limba, nivelul și limba explicațiilor. În această bibliotecă poți citi lecțiile și verifica răspunsurile fără să îți modifici progresul.</p>
    <div className="cl-filters">
      <label>Curs<select value={language} onChange={e=>selectLanguage(e.target.value)}>
        {catalog.courses.map(c=><option key={c.courseId} value={c.learningLanguage}>{titles[c.learningLanguage]}</option>)}
      </select></label>
      <label>Explicații în<select value={support} onChange={e=>{setSupport(e.target.value);setPage(0);}}>
        {manifest.support.map(code=><option key={code} value={code}>{catalog.labels[code]}</option>)}
      </select></label>
      <label>Nivel<select value={level} onChange={e=>{setLevel(e.target.value);setPage(0);}}>
        {Object.keys(manifest.levels).map(code=><option key={code}>{code}</option>)}
      </select></label>
      {lessons&&<label className="cl-mobile">Lecție<select value={page} onChange={e=>selectLesson(Number(e.target.value))}>
        {lessons.map((l,i)=><option key={l.uid} value={i}>{l.id}. {l.title}</option>)}
      </select></label>}
    </div>
    {!current&&<p role="status">Se încarcă lecțiile…</p>}
    {current?.error&&<div role="alert"><p>Nu am putut încărca acest nivel. Verifică legătura la internet și autentificarea.</p>
      <button type="button" onClick={()=>setAttempt(v=>v+1)}>Încearcă din nou</button></div>}
    {lesson&&<div className="cl-body">
      <nav aria-label="Lecții" className="cl-picker">{lessons.map((l,i)=>
        <button key={l.uid} type="button" lang={support} aria-current={i===page} onClick={()=>selectLesson(i)}>{l.id}. {l.title}</button>)}</nav>
      <article ref={article} tabIndex={-1}>
        <small>{titles[language]} · {level} · Lecția {lesson.id} din {lessons.length}</small>
        <LessonReader key={key+lesson.uid} lesson={lesson} language={language} support={support}/>
        <div className="cl-actions">
          {page>0&&<button type="button" onClick={()=>selectLesson(page-1)}>← Înapoi</button>}
          {page+1<lessons.length&&<button className="cl-primary" type="button" onClick={()=>selectLesson(page+1)}>Lecția următoare →</button>}
        </div>
      </article>
    </div>}
  </section>;
}
