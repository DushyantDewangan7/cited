import type { Llm } from './llm';

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

/** Rewrites a follow-up question into a standalone search query. */
export interface QueryRewriter {
  rewrite(history: ChatTurn[], question: string): Promise<string>;
}

const REWRITE_SYSTEM =
  "Rewrite the user's latest question as one standalone question for searching their documents. " +
  'Resolve words like "it", "that" and "the second one" using the conversation. Keep names, ' +
  'numbers and terms exactly as written. Reply with the question only.';

/** Uses the conversation to make follow-ups searchable; on any failure, searches the question as asked. */
export function createRewriter(llm: Llm): QueryRewriter {
  return {
    async rewrite(history, question) {
      if (history.length === 0) return question;
      const turns = history
        .slice(-6)
        .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content.slice(0, 1200)}`)
        .join('\n');
      try {
        const { text } = await llm.complete({
          system: REWRITE_SYSTEM,
          prompt: `Conversation:\n${turns}\n\nLatest question: ${question}`,
          maxTokens: 256,
        });
        const rewritten = text.trim().replace(/^["']+|["']+$/g, '');
        return rewritten && rewritten.length <= 600 ? rewritten : question;
      } catch {
        return question;
      }
    },
  };
}
