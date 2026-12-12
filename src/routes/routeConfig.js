import RecapHub, {LessonSummary, GrammarPage} from '../modules/lessons/RecapHub';
import ActiveRecall from '../modules/lessons/ActiveRecallPage';
import StudioHome from '../modules/exercises/StudioHome';
import ConversationStudio from '../modules/exercises/ConversationStudio';
import SectionFinalTest from '../modules/lessons/SectionFinalTest';
/**
 * Configurația rutelor aplicației „NordLingo”.
 *
 * Fiecare rută definește:
 *   - path      → adresa URL din browser
 *   - exact     → potrivire strictă (doar pentru rute fără sub-pagini)
 *   - component → componenta React afișată la acea adresă
 *
 * Rutele sunt grupate pe secțiuni pentru ușurința în mentenanță.
 */

import React from 'react';
import { Redirect } from 'react-router-dom';
import HomePage from '../modules/layout/Home/HomePage';
import DiscoverCards from '../modules/discover/DiscoverCards';
import NorthernLights from '../modules/discover/NorthernLights';
import Fjords from '../modules/discover/Fjords';
import RightToNature from '../modules/discover/RightToNature';
import Traditions from '../modules/discover/Traditions';
import Pronunciation from '../modules/pronunciation/Pronunciation';
import PracticeGame from '../modules/exercises/PracticeGame';
import GamesHub from '../modules/exercises/GamesHub';
import ActivityGame from '../modules/exercises/ActivityGame';
import Challenge30 from '../modules/exercises/challenge30/Challenge30';
import LessonProgram from '../modules/lessons/norwegian-program/LessonProgram';
import JobsCards from '../modules/jobs/JobsCards';
import Documents from '../modules/jobs/Documents';
import WhatYouNeedToKnow from '../modules/jobs/WhatYouNeedToKnow';
import NorwegianSystem from '../modules/jobs/NorwegianSystem';
import HowToGetHired from '../modules/jobs/HowToGetHired';
import WeatherPage from '../modules/weather/WeatherPage';
import News from '../modules/news/News';
import LearningHub from '../modules/lessons/LearningHub';
import NorwayLifeHub from '../modules/discover/NorwayLifeHub';
import NotFound from '../modules/layout/NotFound';
import ReviewPage from '../modules/lessons/ReviewPage';
import LevelFinalTest from '../modules/lessons/LevelFinalTest';
import GuideArticle from '../modules/discover/GuideArticle';
import AuthPage from '../modules/auth/AuthPage';
import Dashboard from '../modules/dashboard/Dashboard';
import CareerOnboarding from '../modules/onboarding/CareerOnboarding';
import withCareerProfile from '../modules/onboarding/CareerProfileGate';
import PricingPage from '../modules/premium/PricingPage';
import AccountSettings from '../modules/account/AccountSettings';

const PersonalizedDashboard = withCareerProfile(Dashboard);
const PersonalizedLearningHub = withCareerProfile(LearningHub);
const PersonalizedLessonProgram = withCareerProfile(LessonProgram);

const LearningRedirect = () => <Redirect to="/jocuri" />;
const QuizPractice = () => <PracticeGame game="quiz" />;
const OrderPractice = () => <PracticeGame game="order" />;
const WordPractice = () => <PracticeGame game="word" />;
const ListeningPractice = () => <ActivityGame key="listen" game="listen" />;
const WorkMissions = ConversationStudio;

const Library = React.lazy(() => import('../modules/lessons/CourseLibrary'));
const CourseLibrary = () => (
  <React.Suspense fallback={<p role="status">Se încarcă…</p>}>
    <Library />
  </React.Suspense>
);

/** Rutele aplicației, ordonate după secțiune */
const routes = [
  { path: '/cursuri', exact: true, component: CourseLibrary, protected: true },
  { path: '/recapitulare-activa', exact: true, component: ActiveRecall, protected: true },
  { path: '/gramatica', exact: true, component: GrammarPage, protected: true },
  { path: '/recapitulare-azi', exact: true, component: RecapHub, protected: true },
  { path: '/sumar-lectii', exact: true, component: LessonSummary, protected: true },
  { path: '/studio', exact: true, component: StudioHome, protected: true },
  { path: '/scenarii', exact: true, component: ConversationStudio, protected: true },
  { path: '/test-sectiune/:level/:sectionId', exact: true, component: SectionFinalTest },
  // ── Pagina principală ──────────────────────────────────────────────
  {
    path: '/',
    exact: true,
    component: HomePage,
  },

  // ── Descoperă Norvegia ─────────────────────────────────────────────
  {
    path: '/descopera',
    exact: true,
    component: DiscoverCards,
  },
  {
    path: '/viata-in-norvegia/ghid/:slug',
    component: GuideArticle,
  },
  {
    path: '/descopera/ghid/:slug',
    component: GuideArticle,
  },
  {
    path: '/descopera/aurore-boreale',
    component: NorthernLights,
  },
  {
    path: '/descopera/fiorduri',
    component: Fjords,
  },
  {
    path: '/descopera/dreptul-la-natura',
    component: RightToNature,
  },
  {
    path: '/descopera/traditii',
    component: Traditions,
  },

  // ── Învață limba (exerciții și lecții) ─────────────────────────────
  {
    path: '/invata',
    exact: true,
    component: PersonalizedLearningHub,
    protected: true,
  },
  {
    path: '/exerseaza',
    exact: true,
    component: LearningRedirect,
    protected: true,
  },
  {
    path: '/jocuri',
    exact: true,
    component: GamesHub,
    protected: true,
  },
  {
    path: '/asculta-si-alege',
    exact: true,
    component: ListeningPractice,
    protected: true,
  },
  {
    path: '/misiuni-la-serviciu',
    exact: true,
    component: WorkMissions,
    protected: true,
  },
  // Adresă veche păstrată pentru compatibilitate
  {
    path: '/invata-limba',
    exact: true,
    component: PersonalizedLearningHub,
    protected: true,
  },
  {
    path: '/pronuntie',
    component: Pronunciation,
    protected: true,
  },
  {
    path: '/hangman',
    component: WordPractice,
    protected: true,
  },
  {
    path: '/chestionar',
    component: QuizPractice,
    protected: true,
  },
  {
    path: '/drag',
    component: OrderPractice,
    protected: true,
  },
  {
    path: '/challenge30',
    component: Challenge30,
    protected: true,
  },
  {
    path: '/recapitulare',
    exact: true,
    component: ReviewPage,
    protected: true,
  },
  {
    path: '/dashboard',
    exact: true,
    component: PersonalizedDashboard,
    protected: true,
  },
  {
    path: '/cont',
    exact: true,
    component: AccountSettings,
    protected: true,
  },
  {
    path: '/alege-directia',
    exact: true,
    component: CareerOnboarding,
    protected: true,
  },
  {
    path: '/autentificare',
    exact: true,
    component: AuthPage,
  },
  {
    path: '/premium',
    exact: true,
    component: PricingPage,
  },
  {
    path: '/test-final/:level',
    component: LevelFinalTest,
    protected: true,
  },
  {
    path: '/curs/:level/:lessonId',
    component: PersonalizedLessonProgram,
    protected: true,
  },
  {
    path: '/program-norvegiana',
    component: PersonalizedLessonProgram,
    protected: true,
  },

  // ── Utile (joburi și viața în Norvegia) ────────────────────────────
  {
    path: '/joburi',
    exact: true,
    component: JobsCards,
  },
  {
    path: '/joburi/ghid/:slug',
    component: GuideArticle,
  },
  {
    path: '/joburi/acte',
    component: Documents,
  },
  {
    path: '/joburi/cum-te-angajezi',
    component: HowToGetHired,
  },
  {
    path: '/joburi/ce-trebuie-sa-stii',
    component: WhatYouNeedToKnow,
  },
  {
    path: '/joburi/sistemul-norvegian',
    component: NorwegianSystem,
  },

  // ── Informații utile (vreme și știri) ──────────────────────────────
  {
    path: '/weather',
    component: WeatherPage,
  },
  // Redirect vechi pentru compatibilitate (typo „wheather”)
  {
    path: '/wheather',
    component: WeatherPage,
  },
  {
    path: '/news',
    component: News,
  },
  {
    path: '/viata-in-norvegia',
    exact: true,
    component: NorwayLifeHub,
  },
  {
    path: '*',
    component: NotFound,
  },
];

export default routes;
