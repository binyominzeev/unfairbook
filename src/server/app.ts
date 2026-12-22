import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { db, newId, now } from './database.js';
import { requestAnalysis, type AiSettings } from './ai.js';
import { buildAnalysisPrompt } from '../shared/prompt.js';

type Row = Record<string, unknown>;

const app = express();
app.use(express.json({ limit: '2mb' }));

const basicAuthUser = process.env.APP_USERNAME;
const basicAuthPassword = process.env.APP_PASSWORD;
if (Boolean(basicAuthUser) !== Boolean(basicAuthPassword)) {
  throw new Error('Az APP_USERNAME és APP_PASSWORD környezeti változót együtt kell megadni.');
}
if (process.env.NODE_ENV === 'production' && !basicAuthUser) {
  throw new Error('Éles indításhoz állítsd be az APP_USERNAME és APP_PASSWORD értékét.');
}
if (basicAuthUser && basicAuthPassword) {
  app.use((req, res, next) => {
    const header = req.header('authorization') || '';
    const encoded = header.startsWith('Basic ') ? header.slice(6) : '';
    let suppliedUser = '';
    let suppliedPassword = '';
    try {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      if (separator >= 0) {
        suppliedUser = decoded.slice(0, separator);
        suppliedPassword = decoded.slice(separator + 1);
      }
    } catch {
      res.status(401).set('WWW-Authenticate', 'Basic realm="Unfairbook", charset="UTF-8"').end();
      return;
    }
    const matches = (actual: string, expected: string) => {
      const actualBuffer = Buffer.from(actual);
      const expectedBuffer = Buffer.from(expected);
      return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
    };
    if (matches(suppliedUser, basicAuthUser) && matches(suppliedPassword, basicAuthPassword)) {
      next();
      return;
    }
    res.status(401).set('WWW-Authenticate', 'Basic realm="Unfairbook", charset="UTF-8"').end();
  });
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const asyncRoute = (handler: RequestHandler): RequestHandler =>
  (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function requiredText(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
    throw new HttpError(400, `${label}: kötelező szöveges mező.`);
  }
  return value.trim();
}

function optionalLinks(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.some((link) => typeof link !== 'string' || !link.trim())
  ) {
    throw new HttpError(400, `${label}: érvényes linkek listája szükséges.`);
  }
  return value.map((link) => {
    const trimmed = link.trim();
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new HttpError(400, `${label}: minden linknek teljes URL-nek kell lennie.`);
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new HttpError(400, `${label}: csak HTTP- és HTTPS-linkek adhatók meg.`);
    }
    return trimmed;
  });
}

function parseJsonArray(value: unknown): string[] {
  return JSON.parse(String(value)) as string[];
}

function mapPerson(row: Row) {
  return {
    id: row.id,
    name: row.name,
    bio: row.bio,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    conversationCount: row.conversation_count
  };
}

function mapRound(row: Row) {
  return {
    id: row.id,
    position: row.position,
    speakerPersonId: row.speaker_person_id,
    speakerName: row.speaker_name,
    text: row.text,
    sourceLinks: parseJsonArray(row.source_links),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapAnalysis(row: Row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    providerName: row.provider_name,
    model: row.model,
    summary: row.summary,
    selfCritique: row.self_critique,
    uncertainty: row.uncertainty,
    createdAt: row.created_at
  };
}

function findConversation(id: string): Row {
  const conversation = db.prepare(`
    SELECT c.*, p.name AS person_name
    FROM conversations c JOIN people p ON p.id = c.person_id
    WHERE c.id = ?
  `).get(id) as Row | undefined;
  if (!conversation) throw new HttpError(404, 'A beszélgetés nem található.');
  return conversation;
}

function getRounds(conversationId: string) {
  return db.prepare(`
    SELECT r.*, COALESCE(p.name, r.speaker_name) AS speaker_name
    FROM rounds r LEFT JOIN people p ON p.id = r.speaker_person_id
    WHERE r.conversation_id = ? ORDER BY r.position
  `)
    .all(conversationId)
    .map((row) => mapRound(row as Row));
}

function getConversationPromptData(conversationId: string) {
  const row = findConversation(conversationId);
  const rounds = db.prepare(`
    SELECT r.*, COALESCE(p.name, r.speaker_name) AS speaker_name
    FROM rounds r LEFT JOIN people p ON p.id = r.speaker_person_id
    WHERE r.conversation_id = ? ORDER BY r.position
  `)
    .all(conversationId) as Row[];
  return {
    title: String(row.title),
    description: String(row.description),
    personName: String(row.person_name),
    externalLinks: parseJsonArray(row.external_links),
    rounds: rounds.map((round) => ({
      position: Number(round.position),
      speakerName: String(round.speaker_name),
      text: String(round.text),
      sourceLinks: parseJsonArray(round.source_links)
    }))
  };
}

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/people', (_req, res) => {
  const people = db.prepare(`
    SELECT p.*, COUNT(c.id) AS conversation_count
    FROM people p LEFT JOIN conversations c ON c.person_id = p.id
    GROUP BY p.id ORDER BY p.name COLLATE NOCASE
  `).all() as Row[];
  res.json(people.map(mapPerson));
});

app.post('/api/people', (req, res) => {
  const name = requiredText(req.body.name, 'Név');
  const bio = requiredText(req.body.bio ?? '', 'Leírás', true);
  const timestamp = now();
  const person = {
    id: newId(),
    name,
    bio,
    created_at: timestamp,
    updated_at: timestamp
  };
  db.prepare(`
    INSERT INTO people (id, name, bio, created_at, updated_at)
    VALUES (@id, @name, @bio, @created_at, @updated_at)
  `).run(person);
  res.status(201).json({ ...person, createdAt: person.created_at, updatedAt: person.updated_at, conversationCount: 0 });
});

app.put('/api/people/:id', (req, res) => {
  const name = requiredText(req.body.name, 'Név');
  const bio = requiredText(req.body.bio ?? '', 'Leírás', true);
  const result = db.prepare(`
    UPDATE people SET name = ?, bio = ?, updated_at = ? WHERE id = ?
  `).run(name, bio, now(), req.params.id);
  if (!result.changes) throw new HttpError(404, 'A személy nem található.');
  const row = db.prepare(`
    SELECT p.*, COUNT(c.id) AS conversation_count FROM people p
    LEFT JOIN conversations c ON c.person_id = p.id WHERE p.id = ? GROUP BY p.id
  `).get(req.params.id) as Row;
  res.json(mapPerson(row));
});

app.delete('/api/people/:id', (req, res) => {
  const result = db.prepare('DELETE FROM people WHERE id = ?').run(req.params.id);
  if (!result.changes) throw new HttpError(404, 'A személy nem található.');
  res.status(204).end();
});

app.get('/api/people/:id/conversations', (req, res) => {
  const person = db.prepare('SELECT id FROM people WHERE id = ?').get(req.params.id);
  if (!person) throw new HttpError(404, 'A személy nem található.');
  const conversations = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM rounds r WHERE r.conversation_id = c.id) AS round_count,
      (SELECT COUNT(*) FROM analysis_runs a WHERE a.conversation_id = c.id) AS analysis_count
    FROM conversations c WHERE c.person_id = ? ORDER BY c.updated_at DESC
  `).all(req.params.id) as Row[];
  res.json(conversations.map((row) => ({
    id: row.id,
    personId: row.person_id,
    title: row.title,
    description: row.description,
    counterpartName: row.counterpart_name,
    externalLinks: parseJsonArray(row.external_links),
    roundCount: row.round_count,
    analysisCount: row.analysis_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  })));
});

app.post('/api/people/:id/conversations', (req, res) => {
  const person = db.prepare('SELECT id FROM people WHERE id = ?').get(req.params.id);
  if (!person) throw new HttpError(404, 'A személy nem található.');
  const timestamp = now();
  const conversation = {
    id: newId(),
    person_id: req.params.id,
    title: requiredText(req.body.title, 'Cím'),
    description: requiredText(req.body.description ?? '', 'Leírás', true),
    counterpart_name: requiredText(req.body.counterpartName ?? 'Másik fél', 'Másik fél neve'),
    external_links: JSON.stringify(optionalLinks(req.body.externalLinks, 'Külső linkek')),
    created_at: timestamp,
    updated_at: timestamp
  };
  db.prepare(`
    INSERT INTO conversations
      (id, person_id, title, description, counterpart_name, external_links, created_at, updated_at)
    VALUES
      (@id, @person_id, @title, @description, @counterpart_name, @external_links, @created_at, @updated_at)
  `).run(conversation);
  res.status(201).json({
    id: conversation.id,
    personId: conversation.person_id,
    title: conversation.title,
    description: conversation.description,
    counterpartName: conversation.counterpart_name,
    externalLinks: JSON.parse(conversation.external_links),
    roundCount: 0,
    analysisCount: 0,
    createdAt: timestamp,
    updatedAt: timestamp
  });
});

app.get('/api/conversations/:id', (req, res) => {
  const row = findConversation(req.params.id);
  const analyses = db.prepare(`
    SELECT * FROM analysis_runs WHERE conversation_id = ? ORDER BY created_at DESC
  `).all(req.params.id) as Row[];
  const rounds = getRounds(req.params.id);
  res.json({
    id: row.id,
    personId: row.person_id,
    personName: row.person_name,
    title: row.title,
    description: row.description,
    counterpartName: row.counterpart_name,
    externalLinks: parseJsonArray(row.external_links),
    rounds,
    analyses: analyses.map(mapAnalysis),
    roundCount: rounds.length,
    analysisCount: analyses.length,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  });
});

app.put('/api/conversations/:id', (req, res) => {
  const existing = findConversation(req.params.id);
  const values = {
    title: requiredText(req.body.title, 'Cím'),
    description: requiredText(req.body.description ?? '', 'Leírás', true),
    counterpartName: typeof req.body.counterpartName === 'string'
      ? requiredText(req.body.counterpartName, 'Másik fél neve')
      : String(existing.counterpart_name),
    externalLinks: JSON.stringify(optionalLinks(req.body.externalLinks, 'Külső linkek'))
  };
  db.prepare(`
    UPDATE conversations
    SET title = @title, description = @description, counterpart_name = @counterpartName,
        external_links = @externalLinks, updated_at = @updatedAt
    WHERE id = @id
  `).run({ ...values, id: req.params.id, updatedAt: now() });
  res.json({ id: req.params.id, ...values, externalLinks: JSON.parse(values.externalLinks) });
});

app.delete('/api/conversations/:id', (req, res) => {
  const result = db.prepare('DELETE FROM conversations WHERE id = ?').run(req.params.id);
  if (!result.changes) throw new HttpError(404, 'A beszélgetés nem található.');
  res.status(204).end();
});

app.post('/api/conversations/:id/rounds', (req, res) => {
  const conversation = findConversation(req.params.id);
  const max = db.prepare('SELECT MAX(position) AS max FROM rounds WHERE conversation_id = ?')
    .get(req.params.id) as { max: number | null };
  const speakerPersonId = typeof req.body.speakerPersonId === 'string' && req.body.speakerPersonId
    ? req.body.speakerPersonId
    : String(conversation.person_id);
  const speaker = db.prepare('SELECT id, name FROM people WHERE id = ?').get(speakerPersonId) as
    { id: string; name: string } | undefined;
  if (!speaker) throw new HttpError(400, 'Válassz egy létező személyt a thread-elemhez.');
  const timestamp = now();
  const round = {
    id: newId(),
    conversation_id: req.params.id,
    position: (max.max || 0) + 1,
    speaker_person_id: speaker.id,
    speaker_name: speaker.name,
    text: requiredText(req.body.text ?? '', 'Szöveg', true),
    source_links: JSON.stringify(optionalLinks(req.body.sourceLinks, 'Forráslinkek')),
    created_at: timestamp,
    updated_at: timestamp
  };
  db.prepare(`
    INSERT INTO rounds
      (id, conversation_id, position, speaker_person_id, speaker_name, text, source_links,
       created_at, updated_at)
    VALUES
      (@id, @conversation_id, @position, @speaker_person_id, @speaker_name, @text, @source_links,
       @created_at, @updated_at)
  `).run(round);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(timestamp, req.params.id);
  res.status(201).json(mapRound(round));
});

app.put('/api/rounds/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM rounds WHERE id = ?').get(req.params.id) as Row | undefined;
  if (!existing) throw new HttpError(404, 'A forduló nem található.');
  const requestedPersonId = typeof req.body.speakerPersonId === 'string'
    ? req.body.speakerPersonId.trim()
    : '';
  const speaker = requestedPersonId
    ? db.prepare('SELECT id, name FROM people WHERE id = ?').get(requestedPersonId) as
      { id: string; name: string } | undefined
    : undefined;
  if (requestedPersonId && !speaker) {
    throw new HttpError(400, 'Válassz egy létező személyt a thread-elemhez.');
  }
  const round = {
    id: req.params.id,
    speaker_person_id: speaker?.id ?? existing.speaker_person_id,
    speaker_name: speaker?.name ?? existing.speaker_name,
    text: requiredText(req.body.text ?? '', 'Szöveg', true),
    source_links: JSON.stringify(optionalLinks(req.body.sourceLinks, 'Forráslinkek')),
    updated_at: now()
  };
  db.prepare(`
    UPDATE rounds
    SET speaker_person_id = @speaker_person_id, speaker_name = @speaker_name,
        text = @text, source_links = @source_links,
        updated_at = @updated_at WHERE id = @id
  `).run(round);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
    .run(round.updated_at, existing.conversation_id);
  const updated = db.prepare(`
    SELECT r.*, COALESCE(p.name, r.speaker_name) AS speaker_name
    FROM rounds r LEFT JOIN people p ON p.id = r.speaker_person_id
    WHERE r.id = ?
  `).get(req.params.id) as Row;
  res.json(mapRound(updated));
});

app.delete('/api/rounds/:id', (req, res) => {
  const round = db.prepare('SELECT conversation_id, position FROM rounds WHERE id = ?')
    .get(req.params.id) as { conversation_id: string; position: number } | undefined;
  if (!round) throw new HttpError(404, 'A forduló nem található.');
  const reorder = db.transaction(() => {
    db.prepare('DELETE FROM rounds WHERE id = ?').run(req.params.id);
    db.prepare('UPDATE rounds SET position = -position WHERE conversation_id = ? AND position > ?')
      .run(round.conversation_id, round.position);
    db.prepare('UPDATE rounds SET position = -position - 1 WHERE conversation_id = ? AND position < 0')
      .run(round.conversation_id);
    db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
      .run(now(), round.conversation_id);
  });
  reorder();
  res.status(204).end();
});

app.get('/api/conversations/:id/analyses/:analysisId', (req, res) => {
  findConversation(req.params.id);
  const analysis = db.prepare(`
    SELECT * FROM analysis_runs WHERE id = ? AND conversation_id = ?
  `).get(req.params.analysisId, req.params.id) as Row | undefined;
  if (!analysis) throw new HttpError(404, 'Az elemzés nem található.');
  const annotations = db.prepare(`
    SELECT a.*, r.position AS round_number,
      COALESCE(p.name, r.speaker_name) AS speaker_name
    FROM annotations a JOIN rounds r ON r.id = a.round_id
    LEFT JOIN people p ON p.id = r.speaker_person_id
    WHERE a.analysis_id = ? ORDER BY a.ordinal
  `).all(req.params.analysisId) as Row[];
  res.json({
    ...mapAnalysis(analysis),
    prompt: analysis.prompt,
    rawResult: analysis.raw_result,
    annotations: annotations.map((item) => ({
      id: item.id,
      roundId: item.round_id,
      roundNumber: item.round_number,
      speakerName: item.speaker_name,
      quote: item.quote,
      technique: item.technique,
      evidence: item.evidence,
      confidence: item.confidence,
      rationale: item.rationale,
      explanation: item.explanation
    }))
  });
});

app.get('/api/settings', (_req, res) => {
  const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Row;
  res.json({
    providerName: settings.provider_name,
    baseUrl: settings.base_url,
    model: settings.model,
    apiKeyConfigured: Boolean(settings.api_key)
  });
});

app.put('/api/settings', (req, res) => {
  const current = db.prepare('SELECT api_key FROM settings WHERE id = 1').get() as { api_key: string };
  const providerName = requiredText(req.body.providerName, 'Szolgáltató neve');
  const baseUrl = requiredText(req.body.baseUrl, 'API-alapcím');
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new HttpError(400, 'Az API-alapcím nem érvényes URL.');
  }
  if (!['https:', 'http:'].includes(parsedUrl.protocol)) {
    throw new HttpError(400, 'Az API-alapcím csak HTTP vagy HTTPS lehet.');
  }
  const model = requiredText(req.body.model, 'Modellazonosító');
  const apiKey = req.body.clearApiKey === true
    ? ''
    : typeof req.body.apiKey === 'string' && req.body.apiKey
      ? req.body.apiKey.trim()
      : current.api_key;
  db.prepare(`
    UPDATE settings SET provider_name = ?, base_url = ?, api_key = ?, model = ? WHERE id = 1
  `).run(providerName, baseUrl.replace(/\/+$/, ''), apiKey, model);
  res.json({
    providerName,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    model,
    apiKeyConfigured: Boolean(apiKey)
  });
});

app.get('/api/conversations/:id/prompt', (req, res) => {
  const model = buildAnalysisPrompt(getConversationPromptData(String(req.params.id)));
  res.json({ prompt: model });
});

app.post('/api/conversations/:id/analyze', asyncRoute(async (req, res) => {
  const promptData = getConversationPromptData(String(req.params.id));
  const settingsRow = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Row;
  const settings: AiSettings = {
    providerName: String(settingsRow.provider_name),
    baseUrl: String(settingsRow.base_url),
    apiKey: String(settingsRow.api_key),
    model: String(settingsRow.model)
  };
  if (!settings.apiKey) throw new HttpError(400, 'Előbb add meg az AI API-kulcsot a beállításokban.');
  const model = typeof req.body.model === 'string' && req.body.model.trim()
    ? req.body.model.trim()
    : settings.model;
  const prompt = typeof req.body.prompt === 'string' && req.body.prompt.trim()
    ? req.body.prompt
    : buildAnalysisPrompt(promptData);
  if (!model) throw new HttpError(400, 'Nincs beállítva modellazonosító.');

  let analysis: Awaited<ReturnType<typeof requestAnalysis>>['analysis'];
  let raw: string;
  try {
    ({ analysis, raw } = await requestAnalysis(settings, model, prompt));
  } catch (error) {
    throw new HttpError(502, error instanceof Error ? error.message : 'Az AI-elemzés sikertelen.');
  }
  const rounds = db.prepare(`
    SELECT r.*, COALESCE(p.name, r.speaker_name) AS speaker_name
    FROM rounds r LEFT JOIN people p ON p.id = r.speaker_person_id
    WHERE r.conversation_id = ? ORDER BY r.position
  `)
    .all(req.params.id) as Row[];
  const byPosition = new Map(rounds.map((round) => [Number(round.position), round]));
  for (const annotation of analysis.annotations) {
    const round = byPosition.get(annotation.roundNumber);
    if (!round) {
      throw new HttpError(502, `Az AI a nem létező ${annotation.roundNumber}. fordulóra hivatkozott.`);
    }
    const source = String(round.text);
    const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
    if (!normalize(source).includes(normalize(annotation.quote))) {
      throw new HttpError(502, `Az AI által idézett részlet nem található a ${annotation.roundNumber}. forduló eredeti szövegében.`);
    }
  }

  const analysisId = newId();
  const timestamp = now();
  const insert = db.transaction(() => {
    db.prepare(`
      INSERT INTO analysis_runs
        (id, conversation_id, provider_name, model, prompt, summary, self_critique,
         uncertainty, raw_result, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      analysisId,
      req.params.id,
      settings.providerName,
      model,
      prompt,
      analysis.summary,
      analysis.selfCritique,
      analysis.uncertainty,
      raw,
      timestamp
    );
    analysis.annotations.forEach((annotation, ordinal) => {
      const round = byPosition.get(annotation.roundNumber);
      if (!round) throw new Error('Validated annotation round disappeared.');
      db.prepare(`
        INSERT INTO annotations
          (id, analysis_id, round_id, quote, technique, evidence, confidence,
           rationale, explanation, ordinal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newId(),
        analysisId,
        round.id,
        annotation.quote,
        annotation.technique,
        annotation.evidence,
        annotation.confidence,
        annotation.rationale,
        annotation.explanation,
        ordinal
      );
    });
  });
  insert();
  res.status(201).json({
    id: analysisId,
    conversationId: req.params.id,
    providerName: settings.providerName,
    model,
    prompt,
    summary: analysis.summary,
    selfCritique: analysis.selfCritique,
    uncertainty: analysis.uncertainty,
    annotations: analysis.annotations.map((annotation) => {
      const round = byPosition.get(annotation.roundNumber);
      return {
        ...annotation,
        roundId: round?.id,
        speakerName: round?.speaker_name
      };
    }),
    createdAt: timestamp
  });
}));

app.use(express.static(resolve(process.cwd(), 'dist/client')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    next(new HttpError(404, 'Az API-végpont nem található.'));
    return;
  }
  res.sendFile(resolve(process.cwd(), 'dist/client/index.html'), (error) => {
    if (error) next(error);
  });
});

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json({ error: 'A kérés törzse nem érvényes JSON.' });
    return;
  }
  console.error(error);
  res.status(500).json({ error: error instanceof Error ? error.message : 'Belső szerverhiba.' });
};

app.use(errorHandler);

export default app;
