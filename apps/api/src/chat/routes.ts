import { AskBody, REFUSAL_SENTENCE } from '@cited/shared';
import { Router } from 'express';
import { LlmUnavailableError } from '../ai/llm';
import type { AppDeps } from '../app';
import { requireUser } from '../auth/middleware';
import { withUser } from '../db/withUser';
import { HttpError } from '../http/errors';
import { enforceDailyLimit } from '../http/limits';
import { idParam } from '../http/params';
import { openSse } from '../http/sse';
import { parseBody } from '../http/validate';
import { describeError } from '../lib/describeError';
import { log } from '../lib/log';
import {
  addUserMessage,
  createChat,
  documentExists,
  findChat,
  listChats,
  listMessages,
  passageDto,
  recentTurns,
  saveAssistantMessage,
  titleFrom,
  touchChat,
} from './repo';
import { type Passage, passesGate, retrieve } from './retrieve';
import { verifyAnswer } from './verify';

export function chatRouter(deps: AppDeps): Router {
  const { db, embedder, answerer, rewriter, config } = deps;
  const router = Router();
  router.use(requireUser(db));

  router.post('/', async (req, res) => {
    const userId = req.user?.id ?? '';
    res.status(201).json(await withUser(db, userId, (tx) => createChat(tx, userId)));
  });

  router.get('/', async (req, res) => {
    res.json(await withUser(db, req.user?.id ?? '', (tx) => listChats(tx)));
  });

  router.get('/:id/messages', async (req, res) => {
    const chatId = idParam(req.params.id);
    const result = await withUser(db, req.user?.id ?? '', async (tx) =>
      (await findChat(tx, chatId)) ? listMessages(tx, chatId) : null,
    );
    if (!result) throw new HttpError(404, 'not_found');
    res.json(result);
  });

  router.post('/:id/messages', async (req, res) => {
    const userId = req.user?.id ?? '';
    const chatId = idParam(req.params.id);
    const body = parseBody(AskBody, req.body);

    // Everything that can fail with a normal HTTP error happens before the stream opens.
    const history = await withUser(db, userId, async (tx) => {
      if (!(await findChat(tx, chatId))) throw new HttpError(404, 'not_found');
      if (body.documentId && !(await documentExists(tx, body.documentId))) {
        throw new HttpError(404, 'not_found');
      }
      await enforceDailyLimit(tx, 'questions', config.MAX_QUESTIONS_PER_DAY);
      const turns = await recentTurns(tx, chatId);
      await addUserMessage(tx, { userId, chatId, content: body.content });
      await touchChat(tx, chatId, turns.length === 0 ? titleFrom(body.content) : undefined);
      return turns;
    });

    const sse = openSse(res);
    const save = (input: Omit<Parameters<typeof saveAssistantMessage>[1], 'userId' | 'chatId'>) =>
      withUser(db, userId, (tx) => saveAssistantMessage(tx, { userId, chatId, ...input }));

    // What the reader has already seen, so an answer that stops partway can still be kept.
    let passages: Passage[] = [];
    let shown = '';
    let shownBy = '';
    try {
      sse.send({ type: 'status', stage: 'searching' });
      const query = await rewriter.rewrite(history, body.content);
      const [embedding = []] = await embedder.embed([query], 'query');
      passages = await withUser(db, userId, (tx) =>
        retrieve(tx, {
          embedding,
          query,
          model: embedder.model,
          documentId: body.documentId,
          includeSuperseded: body.includeSuperseded,
        }),
      );
      const closest = [...passages].sort((a, b) => b.similarity - a.similarity).slice(0, 3);

      // The gate: nothing close enough means a refusal, and the model is never asked.
      if (!passesGate(passages, config.GATE_MIN_SIMILARITY)) {
        const message = await save({
          content: REFUSAL_SENTENCE,
          status: 'refused',
          blocks: [{ text: REFUSAL_SENTENCE, citations: [], flag: null }],
          model: null,
          passages: closest,
          sources: closest,
          citations: [],
        });
        sse.send({ type: 'refusal', passages: closest.map(passageDto) });
        sse.send({ type: 'done', message });
        return;
      }

      sse.send({ type: 'sources', passages: passages.map(passageDto) });
      sse.send({ type: 'status', stage: 'answering' });
      let text = '';
      let model = '';
      for await (const event of answerer.stream(
        { question: query, asked: body.content, passages },
        sse.signal,
      )) {
        if (event.type === 'text') {
          shown += event.text;
          shownBy = event.model;
          sse.send({ type: 'text', text: event.text });
        } else {
          text = event.text;
          model = event.model;
        }
      }

      const verified = verifyAnswer(text, passages);
      const message = await save({
        content: verified.content,
        status: verified.refused ? 'refused' : 'answered',
        blocks: verified.blocks,
        model,
        passages: verified.refused ? closest : null,
        sources: passages,
        citations: verified.citations.flatMap((c) => {
          const passage = passages[c.passageIndex];
          return passage ? [{ n: c.n, passage, citedText: c.citedText }] : [];
        }),
      });
      sse.send({ type: 'done', message });
    } catch (err) {
      // The model went quiet or failed partway, or the reader left: keep what was shown,
      // verified like any answer, marked incomplete.
      if (shown.trim()) {
        log.warn('answer_incomplete', {
          chatId,
          left: sse.signal.aborted,
          ...describeError(err),
        });
        const verified = verifyAnswer(shown.trimEnd(), passages);
        const message = await save({
          content: verified.content,
          status: 'incomplete',
          blocks: verified.blocks,
          model: shownBy || null,
          passages: null,
          sources: passages,
          citations: verified.citations.flatMap((c) => {
            const passage = passages[c.passageIndex];
            return passage ? [{ n: c.n, passage, citedText: c.citedText }] : [];
          }),
        }).catch(() => null);
        if (message) sse.send({ type: 'done', message });
        return;
      }
      if (sse.signal.aborted) return; // the reader left before anything was shown
      log.error('answer_failed', { chatId, ...describeError(err) });
      const unavailable = err instanceof LlmUnavailableError;
      sse.send({ type: 'error', error: unavailable ? 'answer_unavailable' : 'answer_failed' });
      const message = await save({
        content: unavailable
          ? 'The answer service is busy right now. Try again in a minute.'
          : 'Something went wrong while answering. Try again.',
        status: 'error',
        blocks: null,
        model: null,
        passages: null,
        sources: [],
        citations: [],
      }).catch(() => null);
      if (message) sse.send({ type: 'done', message });
    } finally {
      sse.close();
    }
  });

  return router;
}
