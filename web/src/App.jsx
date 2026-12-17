import { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentUser, logout } from './api';
import Assistant from './components/Assistant';
import Card from './components/Card';
import Spinner from './components/Spinner';
import TopBar from './components/TopBar';
import Chat, { ChatAnswerView } from './pages/Chat';
import Invite from './pages/Invite';
import GitHubTab from './pages/GitHubTab';
import JiraTab from './pages/JiraTab';
import Login, { LoginNotice } from './pages/Login';
import SlackTab from './pages/SlackTab';
import Security, { MaskedTextsTable, SecurityEventsTable } from './pages/Security';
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

export { ChatAnswerView, LoginNotice, MaskedTextsTable, SecurityEventsTable };

export default function App() {
  // Session state kept strictly in React memory (never localStorage or sessionStorage).
  const [currentUser, setCurrentUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [loginNotice, setLoginNotice] = useState({ message: '', code: '' });
  const [route, setRoute] = useState(() => parseRoute(getCurrentPathname()));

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

  const clearLoginNotice = useCallback(() => {
    setLoginNotice({ message: '', code: '' });
  }, []);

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
    try {
      const user = await getCurrentUser();
      setCurrentUser(user || null);
    } catch {
      setCurrentUser(null);
    }
    setLoginNotice({ message: '', code: '' });
    replaceUrl(buildChatPath());
    setRoute(parseRoute(buildChatPath()));
  }, []);

  const isInvite = route.page === 'invite';
  const showLogin = !isInvite && !currentUser;
  const showSecurity = !isInvite && Boolean(currentUser) && route.page === 'security';
  const showSlack = !isInvite && Boolean(currentUser) && route.page === 'slack';
  const showJira = !isInvite && Boolean(currentUser) && route.page === 'jira';
  const showGithub = !isInvite && Boolean(currentUser) && route.page === 'github';
  const activeNav =
    showSecurity ? 'security' : (showSlack && 'slack') || (showJira && 'jira') || (showGithub && 'github') || 'chat';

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
      />

      <main className={`container ${showSecurity ? 'container-wide' : ''}`}>
        {isInvite ? (
          <Invite
            token={route.inviteToken}
            currentUser={currentUser}
            onInviteAccepted={handleInviteAccepted}
            onGoToLogin={() => navigate(buildChatPath())}
            onGoToChat={() => navigate(buildChatPath())}
          />
        ) : checkingSession ? (
          <Card>
            <Spinner label="Checking session…" />
          </Card>
        ) : showLogin ? (
          <Login
            onLoginSuccess={handleLoginSuccess}
            initialError={loginNotice.message}
            initialErrorCode={loginNotice.code}
            onClearInitialError={clearLoginNotice}
          />
        ) : showSecurity ? (
          <Security
            currentUser={currentUser}
            section={route.section}
            requestId={route.requestId}
            onSelectSection={(sec) => navigate(buildSecurityPath(sec))}
            onOpenRequest={(id) => navigate(buildRequestPath(id))}
            onBackToChat={() => navigate(buildChatPath())}
            onSessionLost={handleSessionLost}
          />
        ) : showSlack ? (
          <SlackTab target={route.target} onSelectTarget={(n) => navigate(buildSlackPath(n))} onSessionLost={handleSessionLost} />
        ) : showJira ? (
          <JiraTab target={route.target} onSelectTarget={(k) => navigate(buildJiraPath(k))} onSessionLost={handleSessionLost} />
        ) : showGithub ? (
          <GitHubTab target={route.target} onSelectTarget={(n) => navigate(buildGithubPath(n))} onSessionLost={handleSessionLost} />
        ) : (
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
        />
      ) : null}
    </div>
  );
}
