export type ChatTurn = { role: 'user' | 'assistant'; content: string };

/** Rewrites a follow-up question into a standalone search query. Implemented by the answers task. */
export interface QueryRewriter {
  rewrite(history: ChatTurn[], question: string): Promise<string>;
}
