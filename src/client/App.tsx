import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, jsonBody, linksFromText, linksToText } from './api';
import type {
  Analysis,
  Annotation,
  Conversation,
  ConversationSummary,
  Person,
  Round,
  Settings
} from './types';

const when = (value: string) => new Date(value).toLocaleString('hu-HU', {
  dateStyle: 'medium',
  timeStyle: 'short'
});

function App() {
  const [people, setPeople] = useState<Person[]>([]);
  const [personId, setPersonId] = useState('');
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analysisId, setAnalysisId] = useState('');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [modal, setModal] = useState<'person' | 'conversation' | 'settings' | null>(null);
  const [editingPerson, setEditingPerson] = useState<Person | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [analysisPrompt, setAnalysisPrompt] = useState('');
  const [analysisModel, setAnalysisModel] = useState('');

  const run = async (action: () => Promise<void>) => {
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Váratlan hiba történt.');
    }
  };

  const refreshPeople = async () => {
    const items = await api<Person[]>('/people');
    setPeople(items);
    if (!personId && items.length) setPersonId(items[0].id);
    if (personId && !items.some((item) => item.id === personId)) setPersonId('');
  };

  useEffect(() => {
    void run(async () => {
      await refreshPeople();
      const nextSettings = await api<Settings>('/settings');
      setSettings(nextSettings);
    });
  }, []);

  useEffect(() => {
    setConversationId('');
    setConversation(null);
    setAnalysisId('');
    setAnalysis(null);
    if (!personId) {
      setConversations([]);
      return;
    }
    void run(async () => {
      setConversations(await api<ConversationSummary[]>(`/people/${personId}/conversations`));
    });
  }, [personId]);

  const refreshConversation = async (id = conversationId) => {
    if (!id) return;
    const [detail, summaries] = await Promise.all([
      api<Conversation>(`/conversations/${id}`),
      api<ConversationSummary[]>(`/people/${personId}/conversations`)
    ]);
    setConversation(detail);
    setConversations(summaries);
  };

  useEffect(() => {
    setConversation(null);
    setAnalysisId('');
    setAnalysis(null);
    setAnalysisOpen(false);
    setAnalysisPrompt('');
    if (conversationId) {
      void run(async () => {
        const [detail, summaries] = await Promise.all([
          api<Conversation>(`/conversations/${conversationId}`),
          api<ConversationSummary[]>(`/people/${personId}/conversations`)
        ]);
        setConversation(detail);
        setConversations(summaries);
        setAnalysisId(detail.analyses[0]?.id || '');
      });
    }
  }, [conversationId]);

  useEffect(() => {
    setAnalysis(null);
    if (analysisId && conversationId) {
      void run(async () => {
        const detail = await api<Analysis>(`/conversations/${conversationId}/analyses/${analysisId}`);
        setAnalysis(detail);
        setAnalysisPrompt(detail.prompt);
        setAnalysisModel(detail.model);
      });
    }
  }, [analysisId, conversationId]);

  const openNewPerson = () => {
    setEditingPerson(null);
    setModal('person');
  };

  const savePerson = async (payload: { name: string; bio: string }) => run(async () => {
    const person = editingPerson
      ? await api<Person>(`/people/${editingPerson.id}`, { method: 'PUT', body: jsonBody(payload) })
      : await api<Person>('/people', { method: 'POST', body: jsonBody(payload) });
    await refreshPeople();
    setPersonId(person.id);
    setModal(null);
  });

  const deletePerson = () => {
    if (!personId || !window.confirm('Törlöd a személyt és az összes hozzá tartozó beszélgetést?')) return;
    void run(async () => {
      await api<void>(`/people/${personId}`, { method: 'DELETE' });
      setPersonId('');
      await refreshPeople();
    });
  };

  const saveConversation = async (payload: {
    title: string;
    description: string;
    externalLinks: string[];
  }) => run(async () => {
    const created = await api<ConversationSummary>(`/people/${personId}/conversations`, {
      method: 'POST',
      body: jsonBody(payload)
    });
    setModal(null);
    setConversationId(created.id);
  });

  const deleteConversation = () => {
    if (!conversation || !window.confirm('Törlöd ezt a beszélgetést az összes fordulójával és elemzésével?')) return;
    void run(async () => {
      await api<void>(`/conversations/${conversation.id}`, { method: 'DELETE' });
      setConversationId('');
      setAnalysisId('');
      setConversation(null);
      setConversations(await api<ConversationSummary[]>(`/people/${personId}/conversations`));
    });
  };

  const startAnalysis = () => {
    if (!conversation) return;
    setAnalysisModel(settings?.model || '');
    setAnalysisPrompt('');
    setAnalysisOpen(true);
    void run(async () => {
      const result = await api<{ prompt: string }>(`/conversations/${conversation.id}/prompt`);
      setAnalysisPrompt(result.prompt);
    });
  };

  const submitAnalysis = async (prompt: string, model: string) => run(async () => {
    if (!conversation) return;
    setBusy(true);
    try {
      const result = await api<Analysis>(`/conversations/${conversation.id}/analyze`, {
        method: 'POST',
        body: jsonBody({ prompt, model })
      });
      setAnalysisOpen(false);
      setAnalysisId(result.id);
      setAnalysis(await api<Analysis>(`/conversations/${conversation.id}/analyses/${result.id}`));
      setAnalysisPrompt(result.prompt);
      setAnalysisModel(result.model);
      await refreshConversation(conversation.id);
    } finally {
      setBusy(false);
    }
  });

  const saveSettings = async (payload: {
    providerName: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
    clearApiKey?: boolean;
  }) => run(async () => {
    const updated = await api<Settings>('/settings', {
      method: 'PUT',
      body: jsonBody(payload)
    });
    setSettings(updated);
    setModal(null);
  });

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Unfairbook főoldal">
          <span className="brand-mark">u.</span>
          <span>unfairbook</span>
        </a>
        <div className="topbar-actions">
          <span className="topbar-note">Tények, nem címkék.</span>
          <button className="icon-button settings-button" onClick={() => setModal('settings')} title="Beállítások">
            <span aria-hidden="true">⚙</span><span className="settings-label">Beállítások</span>
          </button>
        </div>
      </header>

      {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError('')}>Bezárás</button></div>}

      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-heading">
            <div>
              <span className="eyebrow">MUNKATÉR</span>
              <h2>Személyek</h2>
            </div>
            <button className="add-round-button" onClick={openNewPerson} aria-label="Személy hozzáadása">+</button>
          </div>
          <button className="new-person-link" onClick={openNewPerson}>＋ Új személy</button>
          <nav className="people-list" aria-label="Személyek">
            {people.map((person) => (
              <button
                key={person.id}
                className={`person-nav ${personId === person.id ? 'selected' : ''}`}
                disabled={busy}
                onClick={() => setPersonId(person.id)}
              >
                <span className="avatar">{person.name.trim().charAt(0).toUpperCase()}</span>
                <span className="person-nav-copy">
                  <strong>{person.name}</strong>
                  <small>{person.conversationCount} beszélgetés</small>
                </span>
                <span className="nav-chevron">›</span>
              </button>
            ))}
            {!people.length && <p className="sidebar-empty">Még nincs személy a munkatérben.</p>}
          </nav>
          <div className="sidebar-footer">
            <span className={`status-dot ${settings?.apiKeyConfigured ? 'is-ready' : ''}`} />
            <span>{settings?.apiKeyConfigured ? 'AI-kapcsolat beállítva' : 'AI-beállítás szükséges'}</span>
            {!settings?.apiKeyConfigured && <button onClick={() => setModal('settings')}>Beállít</button>}
          </div>
        </aside>

        <main className="main-content">
          {!personId && (
            <section className="welcome-card">
              <span className="welcome-glyph">u.</span>
              <span className="eyebrow">ÜDVÖZLÜNK AZ UNFAIRBOOKBAN</span>
              <h1>Értsük meg, <em>mi hangzott el.</em></h1>
              <p>Rögzítsd a beszélgetések üzeneteit, rendeld őket a beszélőkhöz, és vizsgáld meg a konkrét érveket személyeskedés nélkül.</p>
              <button className="primary-button" onClick={openNewPerson}>＋ Első személy hozzáadása</button>
              <div className="principles">
                <div><span>01</span><strong>Minden résztvevő</strong><small>Azonos mérce, pártatlan szemlélet</small></div>
                <div><span>02</span><strong>Konkrét idézetek</strong><small>Állítások helyett pontos szövegrészek</small></div>
                <div><span>03</span><strong>Jelzett bizonytalanság</strong><small>Tény és értelmezés különválasztva</small></div>
              </div>
            </section>
          )}

          {personId && (() => {
            const person = people.find((item) => item.id === personId);
            if (!person) return <div className="loading-state">Betöltés…</div>;
            return (
              <>
                <div className="page-heading">
                  <div>
                    <span className="eyebrow">SZEMÉLYI ADATLAP</span>
                    <h1>{person.name}</h1>
                    {person.bio && <p>{person.bio}</p>}
                  </div>
                  <div className="heading-actions">
                    <button className="quiet-button" onClick={() => { setEditingPerson(person); setModal('person'); }}>Szerkesztés</button>
                    <button className="quiet-button danger-text" onClick={deletePerson}>Törlés</button>
                  </div>
                </div>

                <section className="section-block">
                  <div className="section-title">
                    <div><span className="eyebrow">ARCHÍVUM</span><h2>Beszélgetések <span className="count">{conversations.length}</span></h2></div>
                    <button className="primary-button small" onClick={() => setModal('conversation')}>＋ Új beszélgetés</button>
                  </div>
                  {conversations.length ? (
                    <div className="conversation-grid">
                      {conversations.map((item) => (
                        <button
                          key={item.id}
                          className={`conversation-card ${conversationId === item.id ? 'active' : ''}`}
                          disabled={busy}
                          onClick={() => setConversationId(item.id)}
                        >
                          <span className="card-icon">↗</span>
                          <strong>{item.title}</strong>
                          <span className="card-description">{item.description || 'Nincs leírás hozzáadva.'}</span>
                          <span className="card-meta">{item.roundCount} thread-elem <i>·</i> {item.analysisCount} elemzés</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="empty-panel">
                      <span className="empty-icon">↗</span>
                      <strong>Még nincs beszélgetés</strong>
                      <p>Adj hozzá egy beszélgetést, majd rögzítsd időrendben az üzeneteket és válaszd ki a beszélőket.</p>
                      <button className="quiet-button" onClick={() => setModal('conversation')}>Beszélgetés létrehozása</button>
                    </div>
                  )}
                </section>

                {conversation && (
                  <ConversationWorkspace
                    key={conversation.id}
                    conversation={conversation}
                    people={people}
                    analysis={analysis}
                    analysisId={analysisId}
                    analysisOpen={analysisOpen}
                    analysisPrompt={analysisPrompt}
                    analysisModel={analysisModel}
                    settings={settings}
                    busy={busy}
                    error={error}
                    setAnalysisOpen={setAnalysisOpen}
                    setAnalysisPrompt={setAnalysisPrompt}
                    setAnalysisModel={setAnalysisModel}
                    selectAnalysis={setAnalysisId}
                    onRefresh={() => run(() => refreshConversation())}
                    onStartAnalysis={startAnalysis}
                    onSubmitAnalysis={submitAnalysis}
                    onDelete={deleteConversation}
                  />
                )}
              </>
            );
          })()}
        </main>
      </div>

      {modal === 'person' && (
        <PersonEditor
          person={editingPerson}
          onClose={() => setModal(null)}
          onSave={savePerson}
        />
      )}
      {modal === 'conversation' && (
        <ConversationEditor
          mainPersonName={people.find((person) => person.id === personId)?.name || ''}
          onClose={() => setModal(null)}
          onSave={saveConversation}
        />
      )}
      {modal === 'settings' && (
        <SettingsEditor
          settings={settings}
          onClose={() => setModal(null)}
          onSave={saveSettings}
        />
      )}
    </div>
  );
}

function ConversationWorkspace(props: {
  conversation: Conversation;
  people: Person[];
  analysis: Analysis | null;
  analysisId: string;
  analysisOpen: boolean;
  analysisPrompt: string;
  analysisModel: string;
  settings: Settings | null;
  busy: boolean;
  error: string;
  setAnalysisOpen: (open: boolean) => void;
  setAnalysisPrompt: (prompt: string) => void;
  setAnalysisModel: (model: string) => void;
  selectAnalysis: (id: string) => void;
  onRefresh: () => Promise<void>;
  onStartAnalysis: () => void;
  onSubmitAnalysis: (prompt: string, model: string) => Promise<void>;
  onDelete: () => void;
}) {
  const { conversation, analysis, analysisOpen, analysisPrompt, analysisModel } = props;
  const [copied, setCopied] = useState(false);
  const [threadOpen, setThreadOpen] = useState(true);
  useEffect(() => {
    if (analysis) setThreadOpen(false);
  }, [analysis?.id]);
  const additionalParticipants = new Set(
    conversation.rounds
      .map((round) => round.speakerName)
      .filter((name) => name !== conversation.personName)
  ).size;
  const saveConversation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(`/conversations/${conversation.id}`, {
        method: 'PUT',
        body: jsonBody({
          title: String(form.get('title')),
          description: String(form.get('description')),
          externalLinks: linksFromText(String(form.get('externalLinks')))
        })
      });
      props.onRefresh();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Nem sikerült menteni.');
    }
  };
  const copyPrompt = async () => {
    await navigator.clipboard.writeText(analysisPrompt);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="conversation-workspace">
      <div className="workspace-title">
        <div>
          <span className="eyebrow">BESZÉLGETÉS</span>
          <h2>{conversation.title}</h2>
          <p>Főszereplő: {conversation.personName} <span>·</span> {additionalParticipants} további résztvevő</p>
        </div>
        <div className="heading-actions">
          <button className="quiet-button danger-text" disabled={props.busy} onClick={props.onDelete}>Beszélgetés törlése</button>
          <button className="primary-button small" disabled={props.busy} onClick={props.onStartAnalysis}>✳ Elemzés indítása</button>
        </div>
      </div>

      <details className="conversation-edit">
        <summary>Beszélgetés részleteinek szerkesztése</summary>
        <form onSubmit={saveConversation} className="inline-edit-form">
          <label>Cím<input name="title" defaultValue={conversation.title} required /></label>
          <label>Leírás<textarea name="description" defaultValue={conversation.description} rows={2} /></label>
          <label>Külső linkek <small>URL-enként új sor</small><textarea name="externalLinks" defaultValue={linksToText(conversation.externalLinks)} rows={2} /></label>
          <button className="quiet-button" type="submit">Részletek mentése</button>
        </form>
      </details>
      {conversation.externalLinks.length > 0 && (
        <div className="external-links">
          <span>KÜLSŐ FORRÁSOK</span>
          {conversation.externalLinks.map((link) => <a key={link} href={link} target="_blank" rel="noreferrer">{link} ↗</a>)}
        </div>
      )}

      {props.busy && (
        <div className="analysis-progress" role="status" aria-live="polite">
          <strong>Az AI-elemzés folyamatban van</strong>
          <div className="progress-track" role="progressbar" aria-label="Az elemzés folyamatban van">
            <div className="progress-indicator" />
          </div>
          <span>A szolgáltató válaszára várunk; a hátralévő idő nem ismert.</span>
        </div>
      )}

      {analysisOpen && (
        <section className="analysis-compose panel">
          <div className="section-title">
            <div><span className="eyebrow">ÚJ FUTTATÁS</span><h3>Elemzési prompt</h3></div>
            <button className="icon-button close-button" disabled={props.busy} onClick={() => {
              if (analysis) {
                props.setAnalysisPrompt(analysis.prompt);
                props.setAnalysisModel(analysis.model);
              }
              props.setAnalysisOpen(false);
            }} aria-label="Bezárás">×</button>
          </div>
          {!props.settings?.apiKeyConfigured && (
            <div className="inline-warning">Az elemzés előtt állítsd be az AI-szolgáltatót és az API-kulcsot a Beállításokban.</div>
          )}
          {props.error && <div className="inline-error" role="alert">{props.error}</div>}
          <label>Modellazonosító<input disabled={props.busy} value={analysisModel} onChange={(event) => props.setAnalysisModel(event.target.value)} placeholder="pl. gpt-4o-mini" /></label>
          <label>Teljes, önálló prompt<textarea className="prompt-editor" disabled={props.busy} value={analysisPrompt} onChange={(event) => props.setAnalysisPrompt(event.target.value)} /></label>
          <div className="analysis-actions">
            <span>A prompt a beszélgetést és a kiegyensúlyozott elemzési utasításokat is tartalmazza.</span>
            <button className="primary-button" disabled={props.busy || !props.settings?.apiKeyConfigured || !analysisPrompt} onClick={() => void props.onSubmitAnalysis(analysisPrompt, analysisModel)}>
              {props.busy ? 'Elemzés folyamatban…' : '✳ Elemzés futtatása'}
            </button>
          </div>
        </section>
      )}

      {conversation.analyses.length > 0 && !analysisOpen && (
        <section className="analysis-history panel">
          <div className="section-title">
            <div><span className="eyebrow">AI ÁLTAL GENERÁLT ELEMZÉS</span><h3>Kiemelések és elemzési előzmények</h3></div>
          </div>
          <div className="analysis-tabs">
            {conversation.analyses.map((item) => (
              <button
                key={item.id}
                className={`analysis-tab ${props.analysisId === item.id ? 'active' : ''}`}
                onClick={() => props.selectAnalysis(item.id)}
              >
                <strong>{item.model}</strong><small>{when(item.createdAt)}</small>
              </button>
            ))}
          </div>
          {props.error && <div className="inline-error" role="alert">{props.error}</div>}
          {analysis && <AnalysisView
            analysis={analysis}
            prompt={analysisPrompt}
            model={analysisModel}
            onPromptChange={props.setAnalysisPrompt}
            onModelChange={props.setAnalysisModel}
            onCopy={copyPrompt}
            copied={copied}
            onRerun={() => void props.onSubmitAnalysis(analysisPrompt, analysisModel)}
            busy={props.busy}
          />}
        </section>
      )}

      <details className="thread-details" open={threadOpen} onToggle={(event) => setThreadOpen(event.currentTarget.open)}>
        <summary>
          <span>IDŐRENDI THREAD · {conversation.rounds.length} elem</span>
          <span>{threadOpen ? 'Összecsukás' : 'Teljes thread megnyitása'}</span>
        </summary>
        <div className="rounds-heading">
          <div><h3>Thread-elemek <span className="count">{conversation.rounds.length}</span></h3></div>
          <button className="quiet-button" onClick={() => void addRound(conversation.id, conversation.personId, props.onRefresh)}>＋ Elem hozzáadása</button>
        </div>
        {!conversation.rounds.length && (
          <div className="empty-rounds">Még nincs thread-elem. Adj hozzá egy bejegyzést, majd válaszd ki, ki mondta.</div>
        )}
        <div className="round-list">
          {conversation.rounds.map((round) => (
            <RoundEditor
              key={round.id}
              round={round}
              people={props.people}
              onRefresh={props.onRefresh}
            />
          ))}
        </div>
      </details>
    </section>
  );
}

async function addRound(conversationId: string, personId: string, onRefresh: () => Promise<void>) {
  try {
    await api(`/conversations/${conversationId}/rounds`, {
      method: 'POST',
      body: jsonBody({ speakerPersonId: personId })
    });
    await onRefresh();
  } catch (error) {
    window.alert(error instanceof Error ? error.message : 'Nem sikerült hozzáadni a fordulót.');
  }
}

function RoundEditor(props: {
  round: Round;
  people: Person[];
  onRefresh: () => Promise<void>;
}) {
  const { round } = props;
  const [saving, setSaving] = useState(false);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const selectedSpeakerId = String(form.get('speakerPersonId'));
    setSaving(true);
    try {
      await api(`/rounds/${round.id}`, {
        method: 'PUT',
        body: jsonBody({
          ...(selectedSpeakerId !== '__preserve__' ? { speakerPersonId: selectedSpeakerId } : {}),
          text: String(form.get('text')),
          sourceLinks: linksFromText(String(form.get('sourceLinks')))
        })
      });
      await props.onRefresh();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Nem sikerült menteni a fordulót.');
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Törlöd a ${round.position}. thread-elemet?`)) return;
    try {
      await api(`/rounds/${round.id}`, { method: 'DELETE' });
      await props.onRefresh();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Nem sikerült törölni a fordulót.');
    }
  };
  return (
    <form className="round-card" onSubmit={save}>
      <div className="round-card-heading">
        <span className="round-number">{String(round.position).padStart(2, '0')}</span>
        <strong>{round.position}. thread-elem</strong>
        <label className="speaker-select-label">
          <span>Beszélő</span>
          <select name="speakerPersonId" defaultValue={round.speakerPersonId || '__preserve__'} required>
            {!round.speakerPersonId && <option value="__preserve__">{round.speakerName} · nincs személyhez rendelve</option>}
            {props.people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </label>
        <button type="button" className="text-button danger-text" onClick={() => void remove()}>Törlés</button>
      </div>
      <div className="message-content">
        <label className="speaker-field">
          <span className="speaker-label">{round.speakerName} megnyilvánulása</span>
          <textarea name="text" defaultValue={round.text} rows={4} placeholder="A thread-elem szövege…" />
          <span className="source-label">Forráslinkek · URL-enként új sor</span>
          <textarea className="source-input" name="sourceLinks" defaultValue={linksToText(round.sourceLinks)} rows={1} placeholder="https://…" />
        </label>
      </div>
      <div className="round-footer">
        <span>Időrendi sorrendben rögzítve</span>
        <button className="quiet-button" type="submit" disabled={saving}>{saving ? 'Mentés…' : 'Thread-elem mentése'}</button>
      </div>
    </form>
  );
}

function AnalysisView(props: {
  analysis: Analysis;
  prompt: string;
  model: string;
  onPromptChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onCopy: () => void;
  copied: boolean;
  onRerun: () => void;
  busy: boolean;
}) {
  const { analysis } = props;
  return (
    <div className="analysis-result">
      <div className="result-meta">{analysis.providerName} <i>·</i> {analysis.model} <i>·</i> {when(analysis.createdAt)}</div>
      <div className="analysis-summary">
        <span className="eyebrow">KIEGYENSÚLYOZOTT ÖSSZEGZÉS</span>
        <p>{analysis.summary}</p>
      </div>
      {analysis.annotations.length > 0 ? (
        <div className="annotation-list">
          <h4>Jelölt szövegrészek <span className="count">{analysis.annotations.length}</span></h4>
          {analysis.annotations.map((annotation, index) => (
            <AnnotationCard key={annotation.id || index} annotation={annotation} {...props} />
          ))}
        </div>
      ) : <div className="no-annotations">Az elemzés nem talált kellően alátámasztott vitatechnikát.</div>}
      <div className="reflection-grid">
        <div className="reflection-card">
          <span className="eyebrow">AZ ELEMZÉS ÖNKRITIKÁJA</span>
          <p>{analysis.selfCritique}</p>
        </div>
        <div className="reflection-card uncertainty">
          <span className="eyebrow">BIZONYTALANSÁG ÉS KORLÁTOK</span>
          <p>{analysis.uncertainty}</p>
        </div>
      </div>
      <details className="prompt-details">
        <summary>Prompt szerkesztése és exportálása</summary>
        <p className="prompt-helper">Ez a teljes, önálló prompt bármely külső AI-ban is használható. A szerkesztés nem módosítja a mentett futás előzményeit.</p>
        <label>Modellazonosító<input disabled={props.busy} value={props.model} onChange={(event) => props.onModelChange(event.target.value)} /></label>
        <label>Prompt<textarea className="prompt-editor" disabled={props.busy} value={props.prompt} onChange={(event) => props.onPromptChange(event.target.value)} /></label>
        <div className="prompt-buttons">
          <button className="quiet-button" onClick={() => void props.onCopy()}>{props.copied ? 'Másolva ✓' : 'Másolás'}</button>
          <button className="primary-button small" disabled={props.busy || !props.prompt.trim()} onClick={props.onRerun}>
            {props.busy ? 'Elemzés folyamatban…' : 'Újraelemzés ezzel a prompttal'}
          </button>
        </div>
      </details>
    </div>
  );
}

function AnnotationCard(props: { annotation: Annotation }) {
  const { annotation } = props;
  return (
    <article className="annotation-card">
      <div className="annotation-topline">
        <span className={`evidence-badge ${annotation.evidence}`}>
          {annotation.evidence === 'clear' ? 'Alátámasztott probléma' : 'Vitatott értelmezés'}
        </span>
        <span>{annotation.roundNumber}. thread-elem</span>
        <span className="confidence">Bizonyosság: {confidenceLabel(annotation.confidence)}</span>
      </div>
      <blockquote>„<mark>{annotation.quote}</mark>”</blockquote>
      <div className="annotation-technique">
        <strong>{annotation.technique}</strong>
        <span>— {annotation.speakerName}</span>
      </div>
      <p>{annotation.rationale}</p>
      <details><summary>Értékelés kibontása</summary><p>{annotation.explanation}</p></details>
    </article>
  );
}

function confidenceLabel(value: Annotation['confidence']) {
  return value === 'high' ? 'magas' : value === 'medium' ? 'közepes' : 'alacsony';
}

function Modal(props: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose(); }}>
      <section className={`modal ${props.wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <div className="modal-heading"><h2>{props.title}</h2><button className="icon-button" onClick={props.onClose} aria-label="Bezárás">×</button></div>
        {props.children}
      </section>
    </div>
  );
}

function PersonEditor(props: {
  person: Person | null;
  onClose: () => void;
  onSave: (payload: { name: string; bio: string }) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    try {
      await props.onSave({ name: String(form.get('name')), bio: String(form.get('bio')) });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title={props.person ? 'Személy szerkesztése' : 'Új személy'} onClose={props.onClose}>
      <form className="modal-form" onSubmit={submit}>
        <label>Név<input name="name" defaultValue={props.person?.name || ''} autoFocus required /></label>
        <label>Megjegyzés <span className="optional">nem kötelező</span><textarea name="bio" defaultValue={props.person?.bio || ''} rows={3} /></label>
        <div className="modal-actions"><button type="button" className="quiet-button" onClick={props.onClose}>Mégse</button><button className="primary-button" disabled={saving}>{saving ? 'Mentés…' : 'Mentés'}</button></div>
      </form>
    </Modal>
  );
}

function ConversationEditor(props: {
  mainPersonName: string;
  onClose: () => void;
  onSave: (payload: { title: string; description: string; externalLinks: string[] }) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    try {
      await props.onSave({
        title: String(form.get('title')),
        description: String(form.get('description')),
        externalLinks: linksFromText(String(form.get('externalLinks')))
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="Új beszélgetés" onClose={props.onClose}>
      <form className="modal-form" onSubmit={submit}>
        <div className="settings-intro">
          Ez a beszélgetés {props.mainPersonName} adatlapján jelenik meg főszereplőként. Az egyes thread-elemekhez bármelyik felvitt személy kiválasztható.
        </div>
        <label>Cím<input name="title" placeholder="Miről szólt a beszélgetés?" autoFocus required /></label>
        <label>Leírás<textarea name="description" rows={3} placeholder="Rövid háttér vagy kontextus…" /></label>
        <label>Külső linkek <span className="optional">URL-enként új sor</span><textarea name="externalLinks" rows={2} placeholder="https://…" /></label>
        <div className="modal-actions"><button type="button" className="quiet-button" onClick={props.onClose}>Mégse</button><button className="primary-button" disabled={saving}>{saving ? 'Létrehozás…' : 'Beszélgetés létrehozása'}</button></div>
      </form>
    </Modal>
  );
}

function SettingsEditor(props: {
  settings: Settings | null;
  onClose: () => void;
  onSave: (payload: { providerName: string; baseUrl: string; model: string; apiKey?: string; clearApiKey?: boolean }) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const apiKey = String(form.get('apiKey'));
    setSaving(true);
    try {
      await props.onSave({
        providerName: String(form.get('providerName')),
        baseUrl: String(form.get('baseUrl')),
        model: String(form.get('model')),
        ...(apiKey ? { apiKey } : {}),
        ...(clearKey ? { clearApiKey: true } : {})
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="AI-szolgáltató beállítása" onClose={props.onClose}>
      <form className="modal-form" onSubmit={submit}>
        <div className="settings-intro">Bármely OpenAI-kompatibilis chat completions API használható. A kulcsot az alkalmazás helyi adatbázisa tárolja, és nem küldi vissza a böngészőnek.</div>
        <label>Szolgáltató neve<input name="providerName" defaultValue={props.settings?.providerName || 'OpenAI-kompatibilis'} required /></label>
        <label>API-alapcím<input name="baseUrl" type="url" defaultValue={props.settings?.baseUrl || 'https://api.openai.com/v1'} required /><small>A /chat/completions útvonalat az alkalmazás hozzáfűzi.</small></label>
        <label>Modellazonosító<input name="model" defaultValue={props.settings?.model || ''} placeholder="pl. gpt-4o-mini" required /></label>
        <label>API-kulcs<input name="apiKey" type="password" autoComplete="new-password" placeholder={props.settings?.apiKeyConfigured ? 'Beállítva – üresen hagyva változatlan marad' : 'API-kulcs'} /></label>
        {props.settings?.apiKeyConfigured && <label className="checkbox-label"><input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />Meglévő kulcs törlése</label>}
        <div className="modal-actions"><button type="button" className="quiet-button" onClick={props.onClose}>Mégse</button><button className="primary-button" disabled={saving}>{saving ? 'Mentés…' : 'Beállítások mentése'}</button></div>
      </form>
    </Modal>
  );
}

export default App;
