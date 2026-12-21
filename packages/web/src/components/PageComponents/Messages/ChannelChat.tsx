import { messageTimestamp } from "@core/utils/messageTime";
import { MessageItem } from "@components/PageComponents/Messages/MessageItem.tsx";
import { Separator } from "@components/UI/Separator";
import { Skeleton } from "@components/UI/Skeleton.tsx";
import { useNodeDB } from "@core/stores";
import type { Message } from "@core/stores/messageStore/types.ts";
import type { TFunction } from "i18next";
import { InboxIcon } from "lucide-react";
import { Fragment, Suspense, useMemo, useRef, useLayoutEffect, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";

export interface ChannelChatProps {
  chatKey?: string;
  messages?: Message[];
  unreadAnchorCount?: number;
  onReply?: (message: Message) => void;
  onMention?: (message: Message) => void;
}

function toTs(d: Message["date"]): number {
  return messageTimestamp(d) ?? 0;
}

function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function formatDateLabelFromDayKey(
  dayKey: number,
  t: TFunction<"common", undefined>,
  fmt: Intl.DateTimeFormat,
): string {
  const todayKey = startOfLocalDay(Date.now());
  const yesterday = new Date(todayKey);
  const yestKey = yesterday.setDate(yesterday.getDate() - 1);

  if (dayKey === todayKey) {
    return t("unit.day.today");
  }
  if (dayKey === yestKey) {
    return t("unit.day.yesterday");
  }
  return fmt.format(new Date(dayKey));
}

type DayGroup = { dayKey: number; label: string; items: Message[] };

function groupMessagesByDay(
  messages: Message[],
  t: TFunction<"common", undefined>,
  fmt: Intl.DateTimeFormat,
): DayGroup[] {
  const out: DayGroup[] = [];

  for (const msg of messages) {
    const ts = toTs(msg.date);
    const dayKey = ts ? startOfLocalDay(ts) : 0;
    const last = out[out.length - 1];
    if (last && last.dayKey === dayKey) {
      last.items.push(msg);
    } else {
      out.push({
        dayKey,
        label: dayKey ? formatDateLabelFromDayKey(dayKey, t, fmt) : t("unit.day.unknown"),
        items: [msg],
      });
    }
  }
  return out;
}

const DateDelimiter = ({ label }: { label: string }) => (
  <li aria-label={label}>
    <div className="my-2 flex h-3 items-center justify-center">
      <Separator className="bg-slate-100 dark:bg-slate-800" />
      <div className="mx-5 whitespace-nowrap text-center text-xs text-slate-400">{label}</div>
      <Separator className="bg-slate-100 dark:bg-slate-800" />
    </div>
  </li>
);

const UnreadDelimiter = ({ id, label }: { id: string; label: string }) => (
  <li id={id} aria-label={label} className="scroll-mt-4">
    <div className="my-3 flex items-center justify-center">
      <Separator className="bg-red-500/70 dark:bg-red-500/70" />
      <div className="mx-4 whitespace-nowrap rounded-full border border-red-500/50 bg-red-500/10 px-3 py-0.5 text-center text-[11px] font-semibold uppercase tracking-wide text-red-600 dark:text-red-300">
        {label}
      </div>
      <Separator className="bg-red-500/70 dark:bg-red-500/70" />
    </div>
  </li>
);

const MessageSkeleton = () => {
  return (
    <li className="group w-full py-2 relative list-none rounded-md">
      <div className="grid grid-cols-[auto_1fr] gap-x-2">
        <Skeleton className="size-8 rounded-full" />
        <div className="flex flex-col gap-1.5 min-w-0">
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-3 w-12" />
          </div>
          <Skeleton className="h-4 w-full" />
        </div>
      </div>
    </li>
  );
};

const EmptyState = () => {
  const { t } = useTranslation("messages");
  return (
    <div className="flex flex-1 flex-col place-content-center place-items-center p-8 text-slate-500 dark:text-slate-400">
      <InboxIcon className="mb-2 h-8 w-8" />
      <span className="text-sm">{t("emptyState.text")}</span>
    </div>
  );
};

export const ChannelChat = ({
  chatKey,
  messages = [],
  unreadAnchorCount = 0,
  onReply,
  onMention,
}: ChannelChatProps) => {
  const { i18n, t } = useTranslation();
  const { getMyNode } = useNodeDB();
  const myNodeNum = getMyNode()?.num;

  const locale = useMemo(
    () => i18n.language || (typeof navigator !== "undefined" ? navigator.language : "en-US"),
    [i18n.language],
  );

  const dayLabelFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "long",
        day: "numeric",
      }),
    [locale],
  );

  // Sort messages by date in case they are stored out of order
  const sorted = useMemo(
    () => [...messages].sort((a, b) => toTs(b.date) - toTs(a.date)),
    [messages],
  );

  const groups = useMemo(
    () => groupMessagesByDay(sorted, t, dayLabelFmt),
    [sorted, dayLabelFmt, t],
  );
  const messageIndex = useMemo(
    () => new Map(sorted.map((message) => [message.messageId, message])),
    [sorted],
  );

  const replyTargets = useMemo(() => {
    const s = new Set<number>();
    for (const m of sorted) {
      if (typeof m.replyId === "number") s.add(m.replyId);
    }
    return s;
  }, [sorted]);
  const latestReceivedMessageId = useMemo(
    () => sorted.find((message) => message.from !== myNodeNum)?.messageId,
    [myNodeNum, sorted],
  );
  const firstUnreadMessageId = useMemo(() => {
    if (!unreadAnchorCount || myNodeNum === undefined) return undefined;
    const unreadMessages = sorted
      .filter((message) => message.from !== myNodeNum)
      .slice(0, unreadAnchorCount);
    return unreadMessages.at(-1)?.messageId;
  }, [myNodeNum, sorted, unreadAnchorCount]);

  const listRef = useRef<HTMLUListElement | null>(null);
  const unreadAnchorTargetRef = useRef<number | undefined>(undefined);
  const unreadAnchorScrolledRef = useRef(false);
  const [unreadDividerMessageId, setUnreadDividerMessageId] = useState<number | undefined>(
    undefined,
  );
  const [highlightedMessageId, setHighlightedMessageId] = useState<number | undefined>(undefined);
  const visibleUnreadDividerMessageId = firstUnreadMessageId ?? unreadDividerMessageId;
  const unreadDividerLabel = i18n.language?.toLowerCase().startsWith("it")
    ? "Messaggi non letti"
    : "Unread messages";

  const jumpToMessage = useCallback((messageId: number) => {
    setHighlightedMessageId(messageId);
    // Scroll into view (center) and clear highlight after a short timeout
    requestAnimationFrame(() => {
      const el = document.getElementById(`message-${messageId}`);
      if (el) {
        try {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        } catch {
          /* ignore */
        }
      }
    });

    window.setTimeout(() => setHighlightedMessageId(undefined), 3000);
  }, []);

  useLayoutEffect(() => {
    unreadAnchorTargetRef.current = undefined;
    unreadAnchorScrolledRef.current = false;
    setUnreadDividerMessageId(undefined);
  }, [chatKey]);

  useLayoutEffect(() => {
    if (firstUnreadMessageId !== undefined) {
      setUnreadDividerMessageId(firstUnreadMessageId);
    }
  }, [firstUnreadMessageId]);

  // Auto-scroll to show newest message when messages change.
  // Because the list uses `flex-col-reverse`, scrolling to `top: 0` shows newest messages.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (unreadAnchorTargetRef.current === undefined && firstUnreadMessageId !== undefined) {
      unreadAnchorTargetRef.current = firstUnreadMessageId;
      unreadAnchorScrolledRef.current = false;
    }

    const unreadAnchorTarget = unreadAnchorTargetRef.current;
    if (unreadAnchorTarget !== undefined) {
      if (unreadAnchorScrolledRef.current) {
        if (unreadAnchorCount === 0) {
          unreadAnchorTargetRef.current = undefined;
        }
        return;
      }

      requestAnimationFrame(() => {
        const target =
          document.getElementById(`unread-anchor-${unreadAnchorTarget}`) ??
          document.getElementById(`message-${unreadAnchorTarget}`);
        target?.scrollIntoView({ block: "center", behavior: "auto" });
      });
      unreadAnchorScrolledRef.current = true;
      return;
    }
    try {
      el.scrollTo({ top: 0, behavior: "auto" });
    } catch {
      /* ignore */
    }
  }, [messages.length, firstUnreadMessageId, unreadAnchorCount, chatKey]);

  if (!messages.length) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center">
        <EmptyState />
      </div>
    );
  }

  return (
    <ul ref={listRef} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-3 py-2">
      {groups.map(({ dayKey, label, items }) => (
        <Fragment key={dayKey}>
          {/* Render messages first, then delimiter — with flex-col-reverse this shows the delimiter above that day's messages */}
          {items.map((message) => {
            const messageKey = message.messageId ?? `${message.from}-${message.date}`;
            return (
              <Fragment key={messageKey}>
                <Suspense fallback={<MessageSkeleton />}>
                  <MessageItem
                    message={message}
                    repliedMessage={message.replyId ? messageIndex.get(message.replyId) : undefined}
                    isReplyTarget={replyTargets.has(message.messageId)}
                    isHighlighted={highlightedMessageId === message.messageId}
                    isLatestReceived={message.messageId === latestReceivedMessageId}
                    onJumpToMessage={jumpToMessage}
                    onReply={onReply}
                    onMention={onMention}
                  />
                </Suspense>
                {message.messageId === visibleUnreadDividerMessageId ? (
                  <UnreadDelimiter
                    id={`unread-anchor-${message.messageId}`}
                    label={unreadDividerLabel}
                  />
                ) : null}
              </Fragment>
            );
          })}
          <DateDelimiter label={label} />
        </Fragment>
      ))}
    </ul>
  );
};
