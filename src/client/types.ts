export interface Person {
  id: string;
  name: string;
  bio: string;
  conversationCount: number;
}

export interface ConversationSummary {
  id: string;
  personId: string;
  title: string;
  description: string;
  counterpartName: string;
  externalLinks: string[];
  roundCount: number;
  analysisCount: number;
}

export interface Round {
  id: string;
  position: number;
  speakerPersonId: string | null;
  speakerName: string;
  text: string;
  sourceLinks: string[];
}

export interface AnalysisSummary {
  id: string;
  conversationId: string;
  providerName: string;
  model: string;
  summary: string;
  selfCritique: string;
  uncertainty: string;
  createdAt: string;
}

export interface Annotation {
  id?: string;
  roundId?: string;
  roundNumber: number;
  speakerName: string;
  quote: string;
  technique: string;
  evidence: 'clear' | 'interpretive';
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  explanation: string;
}

export interface Analysis extends AnalysisSummary {
  prompt: string;
  rawResult: string;
  annotations: Annotation[];
}

export interface Conversation extends ConversationSummary {
  personName: string;
  rounds: Round[];
  analyses: AnalysisSummary[];
}

export interface Settings {
  providerName: string;
  baseUrl: string;
  model: string;
  apiKeyConfigured: boolean;
}
