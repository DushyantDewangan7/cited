'use client';

import type { ChatDto, DocumentDto, MessageDto, PassageDto } from '@cited/shared';
import { ArrowUp, Square, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnswerView, StreamingAnswer } from '@/components/answer-view';
import { Button } from '@/components/ui/button';
import { ApiError, api, postJson } from '@/lib/api';
import { askStream, type Selected } from '@/lib/chat';

type Pending = {
  text: string;
  sources: PassageDto[];
  stage: 'searching' | 'answering' | null;
};

const MAX_QUESTION = 2000;

export function ChatPanel({
  docs,
  scopeDocId,
  onClearScope,
  selected,
  onSelect,
  reloadKey,
}: {
  docs: DocumentDto[] | null;
  scopeDocId: string | null;
  onClearScope: () => void;
  selected: Selected | null;
  onSelect: (s: Selected) => void;
  /** Changes when something outside (a delete) may have changed saved answers. */
  reloadKey: number;
}) {
  const [chats, setChats] = useState<ChatDto[] | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const stopper = useRef<AbortController | null>(null);

  const readyCount = docs?.filter((d) => d.currentVersion).length ?? 0;
  // The switch only matters once some document has an older version to search.
  const hasOlder = docs?.some((d) => (d.currentVersion?.versionNo ?? 1) > 1) ?? false;
  const [includeOlder, setIncludeOlder] = useState(false);
  const scopeDoc = docs?.find((d) => d.id === scopeDocId) ?? null;
  // The overview shown before the first question: the chosen document's, else the newest one's.
  const featured =
    (scopeDoc?.currentVersion?.overview ? scopeDoc : null) ??
    docs
      ?.filter((d) => d.currentVersion?.overview)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ??
    null;
  const overview = featured?.currentVersion?.overview ?? null;

  const loadChats = useCallback(async () => {
    const list = await api<ChatDto[]>('/chats');
    setChats(list);
    return list;
  }, []);

  useEffect(() => {
    loadChats()
      .then((list) => setChatId((current) => current ?? list[0]?.id ?? null))
      .catch(() => setChats([]));
  }, [loadChats]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey asks for a fresh copy
  useEffect(() => {
    if (!chatId) {
      setMessages([]);
      return;
    }
    api<MessageDto[]>(`/chats/${chatId}/messages`)
      .then(setMessages)
      .catch(() => setMessages([]));
  }, [chatId, reloadKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever content grows
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages, pending]);

  /** An answer cut short on this screen, shown until the server's saved copy replaces it. */
  function keepPartial(chat: string | null, text: string) {
    const partial: MessageDto = {
      id: `local-partial-${Date.now()}`,
      role: 'assistant',
      content: text.trim(),
      status: 'incomplete',
      blocks: null,
      citations: [],
      passages: null,
      model: null,
      createdAt: new Date().toISOString(),
    };
    setMessages((m) => [...m, partial]);
    // Nothing was shown, so nothing was saved: the note on screen is all there is.
    if (!chat || !partial.content) return;
    // The server keeps what was shown, verified; fetch that copy once it's saved.
    setTimeout(() => {
      api<MessageDto[]>(`/chats/${chat}/messages`)
        .then((saved) => setMessages((m) => (m.includes(partial) ? saved : m)))
        .catch(() => undefined);
    }, 1200);
  }

  async function send(question?: string) {
    const content = (question ?? draft).trim();
    if (!content || pending) return;
    setProblem(null);
    let id = chatId;
    let shown = '';
    let finished = false;
    const controller = new AbortController();
    stopper.current = controller;
    try {
      if (!id) {
        const chat = await postJson<ChatDto>('/chats', {});
        id = chat.id;
        setChatId(chat.id);
      }
      setDraft('');
      const local: MessageDto = {
        id: `local-${Date.now()}`,
        role: 'user',
        content,
        status: null,
        blocks: null,
        citations: [],
        passages: null,
        model: null,
        createdAt: new Date().toISOString(),
      };
      setMessages((m) => [...m, local]);
      setPending({ text: '', sources: [], stage: 'searching' });
      const body = {
        content,
        ...(scopeDocId ? { documentId: scopeDocId } : {}),
        ...(hasOlder && includeOlder ? { includeSuperseded: true } : {}),
      };
      const chat = id;
      await askStream(
        chat,
        body,
        (e) => {
          if (e.type === 'status') setPending((p) => p && { ...p, stage: e.stage });
          else if (e.type === 'sources') setPending((p) => p && { ...p, sources: e.passages });
          else if (e.type === 'text') {
            shown += e.text;
            setPending((p) => p && { ...p, text: p.text + e.text });
          } else if (e.type === 'done') {
            finished = true;
            setMessages((m) => [...m, e.message]);
            setPending(null);
          }
        },
        controller.signal,
      );
      setPending(null);
      // The stream ended without its final message (a dropped connection): keep what came.
      if (!finished && shown.trim()) keepPartial(chat, shown);
      await loadChats();
    } catch (err) {
      setPending(null);
      if (id && shown.trim() && !finished) {
        keepPartial(id, shown);
        if (!controller.signal.aborted) {
          setProblem('The answer was cut off. Ask again for the rest.');
        }
        return;
      }
      if (controller.signal.aborted) {
        keepPartial(null, ''); // stopped before any text: say so under the question
        return;
      }
      if (err instanceof ApiError && err.body.fields) {
        setProblem(
          Object.values(err.body.fields as Record<string, string>)[0] ?? 'Check your question.',
        );
      } else if (err instanceof ApiError && err.status === 404) {
        setProblem('That document or chat no longer exists.');
      } else if (err instanceof ApiError && err.status === 429 && err.body.message) {
        setProblem(err.body.message);
      } else {
        setProblem("Your question didn't reach Cited. Check your connection and ask again.");
      }
      setDraft(content);
    }
  }

  function newChat() {
    setChatId(null);
    setMessages([]);
    setProblem(null);
  }

  return (
    <section aria-label="Ask" className="flex min-h-0 flex-col rounded-xl bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <label htmlFor="chat-select" className="sr-only">
          Conversation
        </label>
        <select
          id="chat-select"
          value={chatId ?? ''}
          onChange={(e) => (e.target.value ? setChatId(e.target.value) : newChat())}
          disabled={pending !== null}
          className="h-8 max-w-[16rem] min-w-0 truncate rounded-md border border-input bg-background px-2 text-sm disabled:opacity-60"
        >
          <option value="">New conversation</option>
          {chats?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <Button
          variant="ghost"
          size="sm"
          onClick={newChat}
          disabled={pending !== null || (!chatId && messages.length === 0)}
        >
          New
        </Button>
        <div className="ml-auto flex min-w-0 items-center gap-1.5 text-[0.8rem] text-muted-foreground">
          {scopeDoc ? (
            <>
              <span className="truncate">
                Asking about <span className="font-medium text-foreground">{scopeDoc.title}</span>
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={onClearScope}
                aria-label="Ask across all documents"
              >
                <X />
              </Button>
            </>
          ) : (
            <span>Asking across all your documents</span>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {messages.length === 0 && !pending ? (
          <div className={`mx-auto max-w-md ${overview ? 'mt-4' : 'mt-[10vh]'}`}>
            <h2 className="text-[1.35rem] font-semibold leading-snug tracking-[-0.01em]">
              Ask about your documents
            </h2>
            <p className="mt-2 text-[0.95rem] text-muted-foreground">
              Every answer quotes the passage it came from. When your documents don't say, Cited
              tells you so instead of guessing.
            </p>
            {readyCount === 0 && (
              <p className="mt-4 text-[0.9rem]">Upload a document on the left to start.</p>
            )}
            {featured && overview && (
              <div className="mt-8 border-t pt-6">
                <h3 className="truncate text-[0.95rem] font-semibold" title={featured.title}>
                  {featured.title}
                </h3>
                <p className="mt-1.5 text-[0.95rem] leading-7">{overview.summary}</p>
                {overview.topics.length > 0 && (
                  <p className="mt-2 text-[0.85rem] text-muted-foreground">
                    Covers {overview.topics.join(', ')}.
                  </p>
                )}
                {overview.questions.length > 0 && (
                  <ul className="mt-4 flex flex-col gap-1.5" aria-label="Questions it answers">
                    {overview.questions.map((q) => (
                      <li key={q}>
                        <button
                          type="button"
                          onClick={() => void send(q)}
                          disabled={pending !== null}
                          className="w-full rounded-lg border border-input px-3 py-2 text-left text-[0.9rem] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                        >
                          {q}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 text-[0.75rem] text-muted-foreground">
                  Summary written by AI when the document was indexed. Answers quote the document
                  itself.
                </p>
              </div>
            )}
          </div>
        ) : (
          <ol className="mx-auto flex max-w-2xl flex-col gap-6">
            {messages.map((m) =>
              m.role === 'user' ? (
                <li
                  key={m.id}
                  className="self-end rounded-xl bg-secondary px-4 py-2.5 text-[0.95rem]"
                >
                  {m.content}
                </li>
              ) : (
                <li key={m.id}>
                  <AnswerView message={m} selected={selected} onSelect={onSelect} />
                </li>
              ),
            )}
            {pending && (
              <li>
                <StreamingAnswer
                  text={pending.text}
                  sources={pending.sources}
                  stage={pending.stage}
                  onSelect={onSelect}
                />
              </li>
            )}
          </ol>
        )}
        <div ref={end} />
      </div>

      <form
        className="border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {problem && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {problem}
          </p>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-input bg-background p-2 focus-within:ring-2 focus-within:ring-ring/40">
          <label htmlFor="question" className="sr-only">
            Your question
          </label>
          <textarea
            id="question"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            maxLength={MAX_QUESTION}
            placeholder={
              readyCount === 0 ? 'Upload a document first' : 'Ask a question about your documents'
            }
            disabled={readyCount === 0}
            className="max-h-40 min-h-[2.75rem] flex-1 resize-none bg-transparent px-2 py-1.5 text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          />
          {pending ? (
            <Button
              type="button"
              size="icon"
              variant="outline"
              onClick={() => stopper.current?.abort()}
              aria-label="Stop answering"
            >
              <Square />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              disabled={!draft.trim() || readyCount === 0}
              aria-label="Ask"
            >
              <ArrowUp />
            </Button>
          )}
        </div>
        {(hasOlder || draft.length > MAX_QUESTION - 200) && (
          <div className="mt-1.5 flex items-center justify-between gap-3 px-1 text-[0.8rem] text-muted-foreground">
            {hasOlder ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={includeOlder}
                  onChange={(e) => setIncludeOlder(e.target.checked)}
                  className="size-3.5 accent-primary"
                />
                Include older versions
              </label>
            ) : (
              <span />
            )}
            {draft.length > MAX_QUESTION - 200 && (
              <span>
                {draft.length} of {MAX_QUESTION} characters
              </span>
            )}
          </div>
        )}
      </form>
    </section>
  );
}
