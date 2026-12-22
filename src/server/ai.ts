export interface AiSettings {
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiAnnotation {
  roundNumber: number;
  quote: string;
  technique: string;
  evidence: 'clear' | 'interpretive';
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  explanation: string;
}

export interface AiAnalysis {
  summary: string;
  selfCritique: string;
  uncertainty: string;
  annotations: AiAnnotation[];
}

export function chatCompletionsUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions')
    ? normalized
    : `${normalized}/chat/completions`;
}

function parseJsonContent(content: unknown): AiAnalysis {
  if (typeof content !== 'string') {
    throw new Error('A modell válasza nem szöveges tartalom.');
  }

  const unfenced = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let value: unknown;
  try {
    value = JSON.parse(unfenced);
  } catch {
    throw new Error('A modell válasza nem érvényes JSON. Próbáld újra vagy módosítsd a promptot.');
  }

  if (!value || typeof value !== 'object') {
    throw new Error('A modell válaszából hiányzik az elemzési objektum.');
  }
  const result = value as Record<string, unknown>;
  if (
    typeof result.summary !== 'string' ||
    typeof result.selfCritique !== 'string' ||
    typeof result.uncertainty !== 'string' ||
    !Array.isArray(result.annotations)
  ) {
    throw new Error('A modell válasza nem tartalmazza az elvárt elemzési mezőket.');
  }

  const annotations = result.annotations.map((item): AiAnnotation => {
    if (!item || typeof item !== 'object') {
      throw new Error('A modell egy hibás annotációt adott vissza.');
    }
    const annotation = item as Record<string, unknown>;
    if (
      !Number.isInteger(annotation.roundNumber) ||
      typeof annotation.quote !== 'string' ||
      typeof annotation.technique !== 'string' ||
      !['clear', 'interpretive'].includes(String(annotation.evidence)) ||
      !['high', 'medium', 'low'].includes(String(annotation.confidence)) ||
      typeof annotation.rationale !== 'string' ||
      typeof annotation.explanation !== 'string'
    ) {
      throw new Error('A modell egy hiányos vagy hibás annotációt adott vissza.');
    }
    return {
      roundNumber: annotation.roundNumber as number,
      quote: annotation.quote,
      technique: annotation.technique,
      evidence: annotation.evidence as AiAnnotation['evidence'],
      confidence: annotation.confidence as AiAnnotation['confidence'],
      rationale: annotation.rationale,
      explanation: annotation.explanation
    };
  });

  return {
    summary: result.summary,
    selfCritique: result.selfCritique,
    uncertainty: result.uncertainty,
    annotations
  };
}

export async function requestAnalysis(
  settings: AiSettings,
  model: string,
  prompt: string
): Promise<{ analysis: AiAnalysis; raw: string }> {
  const response = await fetch(chatCompletionsUrl(settings.baseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2
    }),
    signal: AbortSignal.timeout(120_000)
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1000);
    throw new Error(`Az AI-szolgáltató ${response.status} hibát adott: ${detail}`);
  }

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object') {
    throw new Error('Az AI-szolgáltató válasza hibás formátumú.');
  }
  const choice = (payload as { choices?: Array<{ message?: { content?: unknown } }> })
    .choices?.[0];
  const content = choice?.message?.content;
  const analysis = parseJsonContent(content);
  return { analysis, raw: typeof content === 'string' ? content : JSON.stringify(content) };
}
