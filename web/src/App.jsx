import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentUser, logout } from './api';
import Assistant from './components/Assistant';
import Card from './components/Card';
import Spinner from './components/Spinner';
import { useAssistantBell } from './useAssistantBell';
import TopBar from './components/TopBar';
import Chat, { ChatAnswerView } from './pages/Chat';
import Invite from './pages/Invite';
import GitHubTab from './pages/GitHubTab';
import JiraTab from './pages/JiraTab';
import Login, { LoginNotice } from './pages/Login';
import SlackTab from './pages/SlackTab';
import {
  buildChatPath,
  buildGithubPath,
  buildJiraPath,
  buildRequestPath,
  buildSecurityPath,
  buildSlackPath,
  getCurrentPathname,
  parseRoute,
  pushPath,
  replaceUrl,
} from './router';

const Security = lazy(() => import('./pages/Security')); // admin pages load when first opened (S7-02)
export { ChatAnswerView, LoginNotice };
export { MaskedTextsTable, SecurityEventsTable } from './pages/security/EventTables';

export default function App() {
  // Session state kept strictly in React memory (never localStorage or sessionStorage).
  const [currentUser, setCurrentUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [loginNotice, setLoginNotice] = useState({ message: '', code: '' });
  const [route, setRoute] = useState(() => parseRoute(getCurrentPathname()));
  const bell = useAssistantBell();

  // S6-05: a notification of the robot puts a ready question into the question box (it is never sent by itself).
  const [questionRequest, setQuestionRequest] = useState(null);
  const questionNonceRef = useRef(0);

  const navigate = useCallback((path) => {
    pushPath(path);
    setRoute(parseRoute(path));
    setQuestionRequest(null);
  }, []);

  const handleAskQuestion = useCallback(
    (text) => {
      if (typeof text !== 'string' || !text) return;
      if (parseRoute(getCurrentPathname()).page !== 'chat') {
        navigate(buildChatPath());
      }
      questionNonceRef.current += 1;
      setQuestionRequest({ text, nonce: questionNonceRef.current });
    },
    [navigate],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onPopState = () => setRoute(parseRoute(getCurrentPathname()));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function checkSession() {
      try {
        const user = await getCurrentUser();
        if (!cancelled) setCurrentUser(user || null);
      } catch {
        if (!cancelled) setCurrentUser(null);
      } finally {
        if (!cancelled) setCheckingSession(false);
      }
    }
    checkSession();
    return () => {
      cancelled = true;
    };
  }, []);

  const clearLoginNotice = useCallback(() => setLoginNotice({ message: '', code: '' }), []);

  const handleSessionLost = useCallback(() => {
    setCurrentUser(null);
    setLoginNotice({ message: 'Please sign in.', code: 'UNAUTHENTICATED' });
    navigate(buildChatPath());
  }, [navigate]);

  const handleLoginSuccess = useCallback(
    (user) => {
      setCurrentUser(user);
      setLoginNotice({ message: '', code: '' });
      if (route.page === 'security' && user?.role === 'admin') return;
      navigate(buildChatPath());
    },
    [navigate, route.page],
  );

  const handleLogout = useCallback(async () => {
    await logout();
    setCurrentUser(null);
    setLoginNotice({ message: '', code: '' });
    navigate(buildChatPath());
  }, [navigate]);

  const handleInviteAccepted = useCallback(async () => {
    setCurrentUser((await getCurrentUser().catch(() => null)) || null);
    setLoginNotice({ message: '', code: '' });
    replaceUrl(buildChatPath());
    setRoute(parseRoute(buildChatPath()));
  }, []);

  const isInvite = route.page === 'invite';
  const authed = !isInvite && Boolean(currentUser);
  const showLogin = !isInvite && !currentUser;
  const showSecurity = authed && route.page === 'security';
  const showSlack = authed && route.page === 'slack';
  const showJira = authed && route.page === 'jira';
  const showGithub = authed && route.page === 'github';
  const isChatShell = authed && !showSecurity && !showSlack && !showJira && !showGithub;
  const activeNav = showSecurity ? 'security' : (showSlack && 'slack') || (showJira && 'jira') || (showGithub && 'github') || 'chat';

  return (
    <div className="app">
      <TopBar
        user={currentUser}
        activePage={activeNav}
        showAuthNav={!showLogin}
        onSelectChat={() => navigate(buildChatPath())}
        onSelectSecurity={() => navigate(buildSecurityPath('overview'))}
        onSelectSlack={() => navigate(buildSlackPath())}
        onSelectJira={() => navigate(buildJiraPath())}
        onSelectGithub={() => navigate(buildGithubPath())}
        onLogout={handleLogout}
        bell={bell}
      />

      <main className={`container ${showSecurity || isChatShell || showSlack || showJira || showGithub ? 'container-wide' : ''}`}>
        {isInvite ? (
          <Invite
            token={route.inviteToken}
            currentUser={currentUser}
            onInviteAccepted={handleInviteAccepted}
            onGoToLogin={() => navigate(buildChatPath())}
            onGoToChat={() => navigate(buildChatPath())}
          />
        ) : checkingSession ? (
          <Card><Spinner label="Checking session…" /></Card>
        ) : showLogin ? (
          <Login
            onLoginSuccess={handleLoginSuccess}
            initialError={loginNotice.message}
            initialErrorCode={loginNotice.code}
            onClearInitialError={clearLoginNotice}
          />
        ) : showSecurity ? (
          <Suspense fallback={<Card><Spinner label="Loading…" /></Card>}>
            <Security
              currentUser={currentUser}
              section={route.section}
              requestId={route.requestId}
              onSelectSection={(sec) => navigate(buildSecurityPath(sec))}
              onOpenRequest={(id) => navigate(buildRequestPath(id))}
              onBackToChat={() => navigate(buildChatPath())}
              onSessionLost={handleSessionLost}
            />
          </Suspense>
        ) : showSlack ? (
          <SlackTab target={route.target} onSelectTarget={(n) => navigate(buildSlackPath(n))} onSessionLost={handleSessionLost} onAskQuestion={handleAskQuestion} />
        ) : showJira ? (
          <JiraTab target={route.target} onSelectTarget={(k) => navigate(buildJiraPath(k))} onSessionLost={handleSessionLost} currentUser={currentUser} onAskQuestion={handleAskQuestion} />
        ) : showGithub ? <GitHubTab target={route.target} onSelectTarget={(n) => navigate(buildGithubPath(n))} onSessionLost={handleSessionLost} onAskQuestion={handleAskQuestion} /> : (
          <Chat
            currentUser={currentUser}
            onSessionLost={handleSessionLost}
            questionRequest={questionRequest}
          />
        )}
      </main>

      {currentUser && !isInvite && !checkingSession ? (
        <Assistant
          currentUser={currentUser}
          onAskQuestion={handleAskQuestion}
          onSessionLost={handleSessionLost}
          bell={bell}
        />
      ) : null}
    </div>
  );
}
