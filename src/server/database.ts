import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const databasePath = resolve(process.env.DATABASE_PATH || './data/unfairbook.db');
process.umask(0o077);
mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });

export const db = new Database(databasePath);
db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    counterpart_name TEXT NOT NULL DEFAULT 'Másik fél',
    external_links TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS analysis_runs (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    provider_name TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt TEXT NOT NULL,
    summary TEXT NOT NULL,
    self_critique TEXT NOT NULL,
    uncertainty TEXT NOT NULL,
    raw_result TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    provider_name TEXT NOT NULL DEFAULT 'OpenAI-kompatibilis',
    base_url TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
    api_key TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT ''
  );

  INSERT OR IGNORE INTO settings (id) VALUES (1);
`);

const createRounds = (tableName: string) => `
  CREATE TABLE ${tableName} (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    speaker_person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
    speaker_name TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    source_links TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(conversation_id, position)
  )
`;

const createAnnotations = (tableName: string, roundsTable: string) => `
  CREATE TABLE ${tableName} (
    id TEXT PRIMARY KEY,
    analysis_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
    round_id TEXT NOT NULL REFERENCES ${roundsTable}(id) ON DELETE CASCADE,
    quote TEXT NOT NULL,
    technique TEXT NOT NULL,
    evidence TEXT NOT NULL CHECK (evidence IN ('clear', 'interpretive')),
    confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
    rationale TEXT NOT NULL,
    explanation TEXT NOT NULL,
    ordinal INTEGER NOT NULL
  )
`;

const roundColumns = db.pragma('table_info(rounds)') as Array<{ name: string }>;
if (!roundColumns.length) {
  db.exec(`${createRounds('rounds')}; ${createAnnotations('annotations', 'rounds')};`);
} else if (roundColumns.some((column) => column.name === 'person_text')) {
  db.pragma('foreign_keys = OFF');
  try {
    const migrate = db.transaction(() => {
      db.exec(`${createRounds('rounds_v2')}; ${createAnnotations('annotations_v2', 'rounds_v2')};`);
      const conversations = db.prepare(`
        SELECT c.id, c.person_id, c.counterpart_name, p.name AS person_name
        FROM conversations c JOIN people p ON p.id = c.person_id
      `).all() as Array<{
        id: string;
        person_id: string;
        counterpart_name: string;
        person_name: string;
      }>;
      const conversationById = new Map(conversations.map((row) => [row.id, row]));
      const legacyRounds = db.prepare('SELECT * FROM rounds ORDER BY conversation_id, position')
        .all() as Array<{
          id: string;
          conversation_id: string;
          person_text: string;
          counterpart_text: string;
          person_sources: string;
          counterpart_sources: string;
          created_at: string;
          updated_at: string;
        }>;
      const legacyAnnotations = db.prepare('SELECT * FROM annotations ORDER BY ordinal')
        .all() as Array<{
          id: string;
          analysis_id: string;
          round_id: string;
          speaker: 'person' | 'counterpart';
          quote: string;
          technique: string;
          evidence: string;
          confidence: string;
          rationale: string;
          explanation: string;
          ordinal: number;
        }>;
      const annotationsByRound = new Map<string, typeof legacyAnnotations>();
      for (const annotation of legacyAnnotations) {
        const group = annotationsByRound.get(annotation.round_id) ?? [];
        group.push(annotation);
        annotationsByRound.set(annotation.round_id, group);
      }
      const getMatchingPerson = db.prepare(`
        SELECT id FROM people WHERE name = ? COLLATE NOCASE ORDER BY created_at LIMIT 1
      `);
      const insertRound = db.prepare(`
        INSERT INTO rounds_v2
          (id, conversation_id, position, speaker_person_id, speaker_name, text, source_links,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertAnnotation = db.prepare(`
        INSERT INTO annotations_v2
          (id, analysis_id, round_id, quote, technique, evidence, confidence,
           rationale, explanation, ordinal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const migratedRoundIds = new Map<string, Partial<Record<'person' | 'counterpart', string>>>();
      const nextPositions = new Map<string, number>();

      for (const legacy of legacyRounds) {
        const conversation = conversationById.get(legacy.conversation_id);
        if (!conversation) throw new Error(`Migration: missing conversation ${legacy.conversation_id}`);
        const oldAnnotations = annotationsByRound.get(legacy.id) ?? [];
        const speakerEntries = [
          {
            side: 'person' as const,
            personId: conversation.person_id,
            speakerName: conversation.person_name,
            text: legacy.person_text,
            sources: legacy.person_sources
          },
          {
            side: 'counterpart' as const,
            personId: (getMatchingPerson.get(conversation.counterpart_name) as { id: string } | undefined)?.id ?? null,
            speakerName: conversation.counterpart_name,
            text: legacy.counterpart_text,
            sources: legacy.counterpart_sources
          }
        ];
        const migratedIds: Partial<Record<'person' | 'counterpart', string>> = {};
        for (const entry of speakerEntries) {
          const sources = JSON.parse(entry.sources) as string[];
          if (!entry.text.trim() && !sources.length && !oldAnnotations.some((item) => item.speaker === entry.side)) {
            continue;
          }
          const position = (nextPositions.get(legacy.conversation_id) ?? 0) + 1;
          nextPositions.set(legacy.conversation_id, position);
          const id = randomUUID();
          insertRound.run(
            id,
            legacy.conversation_id,
            position,
            entry.personId,
            entry.speakerName,
            entry.text,
            entry.sources,
            legacy.created_at,
            legacy.updated_at
          );
          migratedIds[entry.side] = id;
        }
        if (!Object.keys(migratedIds).length) {
          const position = (nextPositions.get(legacy.conversation_id) ?? 0) + 1;
          nextPositions.set(legacy.conversation_id, position);
          const id = randomUUID();
          insertRound.run(
            id,
            legacy.conversation_id,
            position,
            conversation.person_id,
            conversation.person_name,
            '',
            '[]',
            legacy.created_at,
            legacy.updated_at
          );
          migratedIds.person = id;
        }
        migratedRoundIds.set(legacy.id, migratedIds);
      }

      for (const annotation of legacyAnnotations) {
        const roundId = migratedRoundIds.get(annotation.round_id)?.[annotation.speaker];
        if (!roundId) {
          throw new Error(`Migration: no message found for annotation ${annotation.id}`);
        }
        insertAnnotation.run(
          annotation.id,
          annotation.analysis_id,
          roundId,
          annotation.quote,
          annotation.technique,
          annotation.evidence,
          annotation.confidence,
          annotation.rationale,
          annotation.explanation,
          annotation.ordinal
        );
      }

      db.exec(`
        DROP TABLE annotations;
        DROP TABLE rounds;
        ALTER TABLE rounds_v2 RENAME TO rounds;
        ALTER TABLE annotations_v2 RENAME TO annotations;
      `);
    });
    migrate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

db.pragma('user_version = 2');

for (const path of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
  if (existsSync(path)) chmodSync(path, 0o600);
}

export function now(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return randomUUID();
}
