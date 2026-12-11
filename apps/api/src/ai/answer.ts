import type { Passage } from '../chat/retrieve';

export type AnswerInput = { question: string; passages: Passage[] };

export type AnswerBlockDraft = {
  text: string;
  citations: { passageIndex: number; citedText: string }[];
};

export type AnswerEvent =
  | { type: 'text'; block: number; text: string }
  | { type: 'citation'; block: number; passageIndex: number; citedText: string }
  | { type: 'end'; blocks: AnswerBlockDraft[]; refused: boolean };

/** Writes an answer from passages only, streaming text and citations. Implemented by the answers task. */
export interface Answerer {
  stream(input: AnswerInput): AsyncIterable<AnswerEvent>;
}
