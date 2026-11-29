// Development preview gallery: every security state on one page (preview.html only).
import { ChatAnswerView, LoginNotice, MaskedTextsTable, SecurityEventsTable } from './App.jsx';
import { ErrorExplanation, EventsSummary, MaskedText, StatusLegend } from './SecurityExplain';
import { ANSWERS, ERRORS, EVENTS, MASKED_ITEMS } from './preview-fixtures';

function ChatExample({ question, data }) {
  const shownQuestion = data.security?.alarm ? '[REDACTED]' : question;
  return (
    <>
      <div className="question-row">
        <span className="question-bubble">
          <MaskedText text={shownQuestion} />
        </span>
      </div>
      <ChatAnswerView answerData={data} />
    </>
  );
}

function Section({ id, title, note, children }) {
  return (
    <section className="card" id={id}>
      <div className="eyebrow">Preview</div>
      <h2>{title}</h2>
      {note && <p className="section-note">{note}</p>}
      {children}
    </section>
  );
}

const SECTIONS = [
  ['clean', 'Chat · clean answer'],
  ['alarm', 'Chat · key in the question (ALARM)'],
  ['suspicious', 'Chat · suspicious messages and link'],
  ['all-suspicious', 'Chat · all messages suspicious'],
  ['no-access', 'Chat · no access'],
  ['error-503', 'Chat · 503'],
  ['login', 'Login errors'],
  ['panel', 'Panel · requests'],
  ['steps', 'Panel · all steps'],
  ['masked-texts', 'Panel · masked texts'],
  ['forbidden', 'Panel · not an admin'],
];

export default function Gallery() {
  const expanded = { '9a1b2c3d4e5f': true, '7c2e9a0b1d3f': true };
  return (
    <div className="app">
      <header className="navbar">
        <div className="brand">
          <span className="brand-mark">ASP</span>
          <span className="brand-name">UI preview</span>
        </div>
        <nav className="nav-links">
          <a className="nav-link" href="?app">
            Open the app with fake data
          </a>
        </nav>
      </header>
      <main className="container">
        <section className="card">
          <div className="eyebrow">Development page</div>
          <h2>Every security state</h2>
          <p className="section-note">
            This page does not connect to the server. The data is fake and written from the
            examples in the API contract; there is no real key, password or personal data. It opens
            only with <code>npm run dev</code> and is not part of the production build.
          </p>
          <ul className="legend">
            {SECTIONS.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`}>{label}</a>
              </li>
            ))}
          </ul>
        </section>

        <Section id="clean" title="Clean answer" note="Nothing was masked, removed or blocked.">
          <ChatExample {...ANSWERS.clean} />
        </Section>

        <Section
          id="alarm"
          title="Key in the question (ALARM)"
          note="The question is not stopped; the key is hidden before the AI and the question also shows [REDACTED]."
        >
          <ChatExample {...ANSWERS.alarm} />
        </Section>

        <Section
          id="suspicious"
          title="Suspicious messages removed, link removed"
          note="Two messages were removed for hidden instructions and one external link was removed from the answer."
        >
          <ChatExample {...ANSWERS.suspicious} />
        </Section>

        <Section
          id="all-suspicious"
          title="All messages suspicious"
          note="Nothing is left to send, so the AI is not called."
        >
          <ChatExample {...ANSWERS.allSuspicious} />
        </Section>

        <Section
          id="no-access"
          title="No access"
          note="The user is not told why (contract S4-01); the real reason is in the Security Panel."
        >
          <ChatExample {...ANSWERS.noAccess} />
        </Section>

        <Section id="error-503" title="Security check is down (503)">
          <ErrorExplanation code={ERRORS.securityCheck.code} message={ERRORS.securityCheck.message} />
        </Section>

        <Section id="login" title="Login errors">
          <LoginNotice message={ERRORS.wrongPassword.message} code={ERRORS.wrongPassword.code} />
          <LoginNotice
            message={ERRORS.tooManyAttempts.message}
            code={ERRORS.tooManyAttempts.code}
            lockoutSecondsLeft={840}
          />
          <LoginNotice message="Please sign in." code="UNAUTHENTICATED" />
        </Section>

        <Section
          id="panel"
          title="Security Panel · by request"
          note="Two requests are open: one stopped at authorization, the other had a key in the question."
        >
          <EventsSummary events={EVENTS} />
          <StatusLegend />
          <SecurityEventsTable events={EVENTS} groupByRequest expandedRequests={expanded} />
        </Section>

        <Section id="steps" title="Security Panel · all steps">
          <SecurityEventsTable events={EVENTS} groupByRequest={false} />
        </Section>

        <Section id="masked-texts" title="Security Panel · masked texts">
          <MaskedTextsTable items={MASKED_ITEMS} expandedItems={{}} />
        </Section>

        <Section id="forbidden" title="Security Panel · not an admin (403)">
          <ErrorExplanation code={ERRORS.forbidden.code} message={ERRORS.forbidden.message} />
        </Section>
      </main>
    </div>
  );
}

/** Marks every preview screen as sample data, so screenshots are not mistaken for real numbers. */
export function SampleDataBadge() {
  return (
    <div className="sample-badge" role="note">
      Preview · sample data
    </div>
  );
}
