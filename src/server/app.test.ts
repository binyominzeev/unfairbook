import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const testDirectory = await mkdtemp(join(tmpdir(), 'unfairbook-test-'));
process.env.DATABASE_PATH = join(testDirectory, 'test.db');
process.env.NODE_ENV = 'test';

const legacyDatabase = new Database(process.env.DATABASE_PATH);
legacyDatabase.exec(`
  CREATE TABLE people (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', counterpart_name TEXT NOT NULL DEFAULT 'Másik fél',
    external_links TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE rounds (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, position INTEGER NOT NULL,
    person_text TEXT NOT NULL DEFAULT '', counterpart_text TEXT NOT NULL DEFAULT '',
    person_sources TEXT NOT NULL DEFAULT '[]', counterpart_sources TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(conversation_id, position)
  );
  CREATE TABLE analysis_runs (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, provider_name TEXT NOT NULL,
    model TEXT NOT NULL, prompt TEXT NOT NULL, summary TEXT NOT NULL,
    self_critique TEXT NOT NULL, uncertainty TEXT NOT NULL, raw_result TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE annotations (
    id TEXT PRIMARY KEY, analysis_id TEXT NOT NULL, round_id TEXT NOT NULL,
    speaker TEXT NOT NULL CHECK (speaker IN ('person', 'counterpart')),
    quote TEXT NOT NULL, technique TEXT NOT NULL,
    evidence TEXT NOT NULL CHECK (evidence IN ('clear', 'interpretive')),
    confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
    rationale TEXT NOT NULL, explanation TEXT NOT NULL, ordinal INTEGER NOT NULL
  );
  INSERT INTO people VALUES
    ('legacy-owner', 'Korábbi főszereplő', '', '2026-01-01', '2026-01-01'),
    ('legacy-counterpart', 'Korábbi másik', '', '2026-01-01', '2026-01-01');
  INSERT INTO conversations VALUES
    ('legacy-conversation', 'legacy-owner', 'Korábbi beszélgetés', '', 'Korábbi másik',
     '[]', '2026-01-01', '2026-01-01');
  INSERT INTO rounds VALUES
    ('legacy-round', 'legacy-conversation', 1, 'Régi főszereplői szöveg',
     'Régi idézet a másik féltől.', '[]', '[]', '2026-01-01', '2026-01-01');
  INSERT INTO analysis_runs VALUES
    ('legacy-analysis', 'legacy-conversation', 'Régi szolgáltató', 'régi-modell',
     'Régi prompt', 'Régi összegzés', 'Régi önkritika', 'Régi bizonytalanság',
     '{"legacy":true}', '2026-01-01');
  INSERT INTO annotations VALUES
    ('legacy-annotation', 'legacy-analysis', 'legacy-round', 'counterpart',
     'Régi idézet a másik féltől.', 'Régi technika', 'interpretive', 'medium',
     'Régi indoklás', 'Régi magyarázat', 0);
`);
legacyDatabase.close();

const [{ default: app }, { db }] = await Promise.all([
  import('./app.js'),
  import('./database.js')
]);

function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('A tesztszerver nem kapott portot.'));
        return;
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

let applicationServer: Server | undefined;
let mockAiServer: Server | undefined;
after(async () => {
  if (applicationServer?.listening) await close(applicationServer);
  if (mockAiServer?.listening) await close(mockAiServer);
  db.close();
  await rm(testDirectory, { recursive: true, force: true });
});

test('legacy migration, multi-participant thread and model-specific analysis history', async () => {
  const received: Array<{ model: string; prompt: string }> = [];
  mockAiServer = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const input = JSON.parse(Buffer.concat(chunks).toString()) as {
        model: string;
        messages: Array<{ content: string }>;
        temperature?: number;
      };
      if ('temperature' in input) {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'temperature is unsupported' } }));
        return;
      }
      received.push({ model: input.model, prompt: input.messages[0].content });
      const result = {
        summary: `Összegzés ${input.model}`,
        selfCritique: 'Az idézet rövid kontextusa hiányozhat.',
        uncertainty: 'A források tartalmát nem ellenőriztem.',
        annotations: [{
          roundNumber: input.model === 'model-b' ? 3 : 1,
          quote: input.model === 'hallucinated'
            ? 'Nem hangzott el.'
            : input.model === 'model-b'
              ? 'A harmadik fél is hozzászól.'
              : 'Ezt nem tudhatod.',
          technique: 'Személyeskedés',
          evidence: 'interpretive',
          confidence: 'medium',
          rationale: 'A másik fél tudására utal.',
          explanation: 'A teljes beszélgetési környezet alapján árnyalható.'
        }]
      };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(result) } }]
      }));
    });
  });
  const aiBaseUrl = await listen(mockAiServer);
  applicationServer = createServer(app);
  const baseUrl = await listen(applicationServer);

  const call = async <T>(path: string, init: RequestInit = {}) => {
    const response = await fetch(`${baseUrl}/api${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init.headers }
    });
    const body = response.status === 204 ? null : await response.json() as T;
    return { response, body };
  };
  const body = (value: unknown) => JSON.stringify(value);

  const personResult = await call<{ id: string }>('/people', {
    method: 'POST',
    body: body({ name: 'Tesztelő', bio: 'Jegyzet' })
  });
  assert.equal(personResult.response.status, 201);
  const personId = personResult.body!.id;
  const secondPerson = await call<{ id: string }>('/people', {
    method: 'POST',
    body: body({ name: 'Résztvevő kettő' })
  });
  const thirdPerson = await call<{ id: string }>('/people', {
    method: 'POST',
    body: body({ name: 'Résztvevő három' })
  });

  const conversationResult = await call<{ id: string }>(`/people/${personId}/conversations`, {
    method: 'POST',
    body: body({
      title: 'Tesztvita',
      description: 'Rövid leírás',
      externalLinks: ['https://example.org/source']
    })
  });
  const conversationId = conversationResult.body!.id;

  const firstRound = await call<{ id: string; position: number }>(`/conversations/${conversationId}/rounds`, {
    method: 'POST',
    body: body({
      speakerPersonId: personId,
      text: 'Ezt nem tudhatod. Itt a saját állításom.',
      sourceLinks: ['https://example.org/person']
    })
  });
  assert.equal(firstRound.body!.position, 1);
  await call(`/conversations/${conversationId}/rounds`, {
    method: 'POST',
    body: body({ speakerPersonId: secondPerson.body!.id, text: 'A második fél válasza.' })
  });
  await call(`/conversations/${conversationId}/rounds`, {
    method: 'POST',
    body: body({ speakerPersonId: thirdPerson.body!.id, text: 'A harmadik fél is hozzászól.' })
  });
  const thread = await call<{
    rounds: Array<{ speakerPersonId: string; speakerName: string; text: string }>;
  }>(`/conversations/${conversationId}`);
  assert.deepEqual(thread.body!.rounds.map(({ speakerPersonId, speakerName }) => ({
    speakerPersonId,
    speakerName
  })), [
    { speakerPersonId: personId, speakerName: 'Tesztelő' },
    { speakerPersonId: secondPerson.body!.id, speakerName: 'Résztvevő kettő' },
    { speakerPersonId: thirdPerson.body!.id, speakerName: 'Résztvevő három' }
  ]);

  const exportedPrompt = await call<{ prompt: string }>(`/conversations/${conversationId}/prompt`);
  assert.match(exportedPrompt.body!.prompt, /Ezt nem tudhatod/);
  assert.match(exportedPrompt.body!.prompt, /A harmadik fél is hozzászól/);
  assert.match(exportedPrompt.body!.prompt, /Résztvevő kettő/);
  assert.match(exportedPrompt.body!.prompt, /selfCritique/);

  const legacyConversation = await call<{
    rounds: Array<{ id: string; speakerName: string; speakerPersonId: string | null; text: string }>;
  }>('/conversations/legacy-conversation');
  assert.deepEqual(legacyConversation.body!.rounds.map((round) => round.text), [
    'Régi főszereplői szöveg',
    'Régi idézet a másik féltől.'
  ]);
  assert.equal(legacyConversation.body!.rounds[1].speakerPersonId, 'legacy-counterpart');
  const legacyAnalysis = await call<{
    annotations: Array<{ speakerName: string; quote: string; roundNumber: number }>;
  }>('/conversations/legacy-conversation/analyses/legacy-analysis');
  assert.deepEqual(legacyAnalysis.body!.annotations[0], {
    id: 'legacy-annotation',
    roundId: legacyConversation.body!.rounds[1].id,
    roundNumber: 2,
    speakerName: 'Korábbi másik',
    quote: 'Régi idézet a másik féltől.',
    technique: 'Régi technika',
    evidence: 'interpretive',
    confidence: 'medium',
    rationale: 'Régi indoklás',
    explanation: 'Régi magyarázat'
  });

  await call('/settings', {
    method: 'PUT',
    body: body({
      providerName: 'Helyi tesztszolgáltató',
      baseUrl: `${aiBaseUrl}/v1`,
      model: 'model-a',
      apiKey: 'test-only-key'
    })
  });

  for (const model of ['model-a', 'model-b']) {
    const runPrompt = `Saját exportált prompt: ${model}`;
    const result = await call<{ id: string; model: string }>(`/conversations/${conversationId}/analyze`, {
      method: 'POST',
      body: body({ prompt: runPrompt, model })
    });
    assert.equal(result.response.status, 201);
    assert.equal(result.body!.model, model);
    const detail = await call<{
      prompt: string;
      annotations: Array<{ quote: string; roundNumber: number; speakerName: string }>;
      selfCritique: string;
    }>(`/conversations/${conversationId}/analyses/${result.body!.id}`);
    assert.equal(detail.body!.prompt, runPrompt);
    assert.equal(
      detail.body!.annotations[0].quote,
      model === 'model-b' ? 'A harmadik fél is hozzászól.' : 'Ezt nem tudhatod.'
    );
    assert.equal(detail.body!.annotations[0].roundNumber, model === 'model-b' ? 3 : 1);
    assert.equal(
      detail.body!.annotations[0].speakerName,
      model === 'model-b' ? 'Résztvevő három' : 'Tesztelő'
    );
    assert.match(detail.body!.selfCritique, /kontextusa/);
  }

  assert.deepEqual(received.map((entry) => entry.model), ['model-a', 'model-b']);
  assert.equal(received[0].prompt, 'Saját exportált prompt: model-a');

  const invalidCitation = await call(`/conversations/${conversationId}/analyze`, {
    method: 'POST',
    body: body({ prompt: 'Próba', model: 'hallucinated' })
  });
  assert.equal(invalidCitation.response.status, 502);
  assert.match((invalidCitation.body as { error: string }).error, /nem található/);

  const rejectedLink = await call(`/people/${personId}/conversations`, {
    method: 'POST',
    body: body({ title: 'Hibás link', externalLinks: ['javascript:alert(1)'] })
  });
  assert.equal(rejectedLink.response.status, 400);

  await call(`/people/${personId}`, { method: 'DELETE' });
  const deletedConversation = await call(`/conversations/${conversationId}`);
  assert.equal(deletedConversation.response.status, 404);
});
