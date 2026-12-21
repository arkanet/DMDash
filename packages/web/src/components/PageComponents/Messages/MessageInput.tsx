import { Button } from "@components/UI/Button.tsx";
import { useMessages } from "@core/stores";
import type { Message } from "@core/stores/messageStore/types.ts";
import type { Types } from "@meshtastic/core";
import { ReplyIcon, SendIcon, XIcon } from "lucide-react";
import {
  startTransition,
  useEffect,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
  useCallback,
  useId,
} from "react";
// useNodeDB not required in this component
import MentionAutocomplete from "./MentionAutocomplete";
import EmojiPicker, {
  EmojiClickData,
  EmojiStyle,
  Theme as EmojiPickerTheme,
} from "emoji-picker-react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@core/hooks/useTheme.ts";
import { useMobileEmojiPicker } from "./useMobileEmojiPicker.ts";

const calculateBytes = (text: string) => new Blob([text]).size;

const getActiveMentionQuery = (value: string, caretPosition: number | null): string | null => {
  if (caretPosition === null) {
    return null;
  }

  const beforeCaret = value.slice(0, caretPosition);
  const at = beforeCaret.lastIndexOf("@");

  if (at < 0 || (at > 0 && !/\s/.test(beforeCaret.charAt(at - 1)))) {
    return null;
  }

  const query = beforeCaret.slice(at + 1);

  return /\s/.test(query) ? null : query;
};

export interface MessageInputProps {
  onSend: (message: string, opts?: { compress?: boolean }) => void;
  to: Types.Destination;
  maxBytes: number;
  replyTo?: Message;
  replyMentionToken?: string;
  onClearReply?: () => void;
  compressionPreferenceKey?: string;
  compressionAutoSignal?: number;
  // When `mentionOpen` is true the input should open the mention selector.
  mentionOpen?: boolean;
  onMentionHandled?: () => void;
  onCompressionChange?: (compress: boolean) => void;
}

export interface MessageInputHandle {
  focus: () => void;
  setCompression: (compress: boolean) => void;
}

export const MessageInput = forwardRef(
  (
    {
      onSend,
      to,
      maxBytes,
      replyTo,
      replyMentionToken,
      onClearReply,
      compressionPreferenceKey,
      compressionAutoSignal,
      mentionOpen,
      onMentionHandled,
      onCompressionChange,
    }: MessageInputProps,
    ref: React.Ref<MessageInputHandle | null>,
  ) => {
    const { setDraft, getDraft, clearDraft } = useMessages();
    const { t } = useTranslation("messages");
    const inputId = useId();
    const autoInsertedMentionRef = useRef<string | undefined>(undefined);

    const initialDraft = getDraft(to);
    const [localDraft, setLocalDraft] = useState(initialDraft);
    const [messageBytes, setMessageBytes] = useState(() => calculateBytes(initialDraft));
    const [compress, setCompress] = useState(false);
    const [showPicker, setShowPicker] = useState(false);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    const pickerRef = useRef<HTMLDivElement | null>(null);
    const [caretPos, setCaretPos] = useState<number | null>(null);
    const [forcedMentionQuery, setForcedMentionQuery] = useState<string | null>(null);
    const { theme, preference } = useTheme();
    const isMobileEmojiPicker = useMobileEmojiPicker();
    const isLightTheme = theme === "light";
    const outerBg = isLightTheme ? undefined : "var(--gateway-bg, #222)";
    const midBg = isLightTheme ? undefined : "rgba(255,255,255,0.03)";
    const searchBg = isLightTheme ? undefined : "rgba(255,255,255,0.06)";
    // Dark-theme CSS variable fallbacks used by emoji-picker-react when forcing dark mode
    const darkOuterBg = "var(--gateway-bg, #222)";
    const darkMidBg = "rgba(255,255,255,0.03)";
    const darkSearchBg = "rgba(255,255,255,0.06)";
    const pickerThemeClass =
      theme === "dark" ? "epr-dark-theme" : preference === "system" ? "epr-auto-theme" : "";
    const pickerTheme =
      theme === "dark"
        ? EmojiPickerTheme.DARK
        : preference === "system"
          ? EmojiPickerTheme.AUTO
          : EmojiPickerTheme.LIGHT;

    const resizeTextarea = useCallback(() => {
      const el = inputRef.current;
      if (!el) return;

      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }, []);

    const updateCompress = useCallback(
      (nextCompress: boolean) => {
        setCompress(nextCompress);
        onCompressionChange?.(nextCompress);
      },
      [onCompressionChange],
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          inputRef.current?.focus();
        },
        setCompression: updateCompress,
      }),
      [updateCompress],
    );

    // If the EmojiPicker renders into a portal (body), ensure the theme class and
    // CSS variables are available globally so the picker's internal selectors work.
    useEffect(() => {
      if (!showPicker) return;

      const root = document.documentElement;
      const appliedClass = pickerThemeClass || (isLightTheme ? "" : "epr-dark-theme");

      if (appliedClass) root.classList.add(appliedClass);

      // Set dark fallback variables on root so picker sees them regardless of mount point
      root.style.setProperty("--epr-dark-bg-color", darkOuterBg);
      root.style.setProperty("--epr-dark-reactions-bg-color", darkMidBg);
      root.style.setProperty("--epr-dark-search-input-bg-color", darkSearchBg);

      // Also try to find the picker root element (portal) and apply the same
      // variables and class inline so the picker will immediately reflect
      // dark values even if global CSS isn't applied yet or is overridden.
      try {
        const pickerRoot = document.querySelector<HTMLElement>(
          ".EmojiPickerReact, .epr-main, .EmojiPickerReactRoot",
        );
        if (pickerRoot) {
          if (appliedClass) pickerRoot.classList.add(appliedClass);
          pickerRoot.style.setProperty("--epr-bg-color", darkOuterBg);
          pickerRoot.style.setProperty("--epr-reactions-bg-color", darkMidBg);
          pickerRoot.style.setProperty("--epr-search-input-bg-color", darkSearchBg);
          pickerRoot.style.setProperty("--epr-category-label-bg-color", darkMidBg);
          pickerRoot.style.setProperty("--epr-picker-border-color", "#2b2b2b");
          // debug info in console to help diagnosis
          // eslint-disable-next-line no-console
          console.debug("EmojiPicker root found; applied dark vars and class", {
            appliedClass,
            pickerRoot,
          });
        } else {
          // eslint-disable-next-line no-console
          console.debug("EmojiPicker root not found yet; will rely on document root variables");
        }
      } catch {
        // ignore DOM errors
      }

      // Diagnostic logging to help determine why emoji glyphs may be missing.
      try {
        // list stylesheet hrefs and detect any emoji-picker matches
        const links = Array.from(
          document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]"),
        );
        const linkInfo = links.map((l) => ({ href: l.href, id: l.id || null }));
        // Try to access cssRules for same-origin stylesheets; cross-origin will throw
        const cssRuleCounts = links.map((l) => {
          try {
            // @ts-ignore access may throw
            return {
              href: l.href,
              rules: (l.sheet && (l.sheet as CSSStyleSheet).cssRules?.length) || 0,
            };
          } catch {
            return { href: l.href, rules: "cross-origin" };
          }
        });

        // Inspect a sample emoji element if present
        const sample = document.querySelector<HTMLElement>(
          ".epr-emoji, .epr-emoji-item, .epr-emoji-button, button[aria-label^=emoji]",
        );
        let sampleInfo: Record<string, unknown> | null = null;
        if (sample) {
          const cs = window.getComputedStyle(sample);
          const rect = sample.getBoundingClientRect();
          sampleInfo = {
            text: (sample.textContent || "").slice(0, 40),
            width: rect.width,
            height: rect.height,
            backgroundImage: cs.backgroundImage,
            fontFamily: cs.fontFamily,
            color: cs.color,
            display: cs.display,
          };
        }

        // eslint-disable-next-line no-console
        console.debug("EmojiPicker diagnostics", {
          linkInfo,
          cssRuleCounts,
          sampleInfo,
        });
      } catch (e) {
        // eslint-disable-next-line no-console
        console.debug("EmojiPicker diagnostics failed", e);
      }

      return () => {
        if (appliedClass) root.classList.remove(appliedClass);
        root.style.removeProperty("--epr-dark-bg-color");
        root.style.removeProperty("--epr-dark-reactions-bg-color");
        root.style.removeProperty("--epr-dark-search-input-bg-color");
      };
    }, [showPicker, pickerThemeClass, darkOuterBg, darkMidBg, darkSearchBg, isLightTheme]);

    // Ensure global dark vars/class are present when the app theme is dark so
    // the picker will render correctly even if it mounts before this component
    // (portal) or when it's open later. Keep these in sync with `theme`.
    useEffect(() => {
      const root = document.documentElement;
      const isDark = theme === "dark";
      const autoClass = "epr-auto-theme";
      const darkClass = "epr-dark-theme";

      if (isDark) {
        root.classList.add(darkClass);
        root.classList.remove(autoClass);
      } else {
        // For non-dark (light), remove any picker theme classes so defaults apply
        root.classList.remove(darkClass);
        root.classList.remove(autoClass);
      }

      // Set a small set of dark variables the picker expects. These are safe
      // defaults and won't affect light theme since they're only used by the
      // picker's dark-mode mapping.
      if (isDark) {
        root.style.setProperty("--epr-dark-bg-color", darkOuterBg);
        root.style.setProperty("--epr-dark-reactions-bg-color", darkMidBg);
        root.style.setProperty("--epr-dark-search-input-bg-color", darkSearchBg);
        root.style.setProperty("--epr-dark-picker-border-color", "#2b2b2b");
        root.style.setProperty("--epr-dark-text-color", "#d0d0d0");
        root.style.setProperty("--epr-dark-hover-bg-color", "rgba(255,255,255,0.02)");
        root.style.setProperty("--epr-dark-focus-bg-color", "rgba(255,255,255,0.03)");
        // Also set the main variables to dark values so portaled picker uses them
        root.style.setProperty("--epr-bg-color", darkOuterBg);
        root.style.setProperty("--epr-reactions-bg-color", darkMidBg);
        root.style.setProperty("--epr-search-input-bg-color", darkSearchBg);
        root.style.setProperty("--epr-category-label-bg-color", darkMidBg);
        root.style.setProperty("--epr-picker-border-color", "#2b2b2b");
        root.style.setProperty("--epr-text-color", "#d0d0d0");
      } else {
        root.style.removeProperty("--epr-dark-bg-color");
        root.style.removeProperty("--epr-dark-reactions-bg-color");
        root.style.removeProperty("--epr-dark-search-input-bg-color");
        root.style.removeProperty("--epr-dark-picker-border-color");
        root.style.removeProperty("--epr-dark-text-color");
        root.style.removeProperty("--epr-dark-hover-bg-color");
        root.style.removeProperty("--epr-dark-focus-bg-color");
        root.style.removeProperty("--epr-bg-color");
        root.style.removeProperty("--epr-reactions-bg-color");
        root.style.removeProperty("--epr-search-input-bg-color");
        root.style.removeProperty("--epr-category-label-bg-color");
        root.style.removeProperty("--epr-picker-border-color");
        root.style.removeProperty("--epr-text-color");
      }

      return () => {
        root.classList.remove(darkClass);
        root.classList.remove(autoClass);
        root.style.removeProperty("--epr-dark-bg-color");
        root.style.removeProperty("--epr-dark-reactions-bg-color");
        root.style.removeProperty("--epr-dark-search-input-bg-color");
        root.style.removeProperty("--epr-dark-picker-border-color");
        root.style.removeProperty("--epr-dark-text-color");
        root.style.removeProperty("--epr-dark-hover-bg-color");
        root.style.removeProperty("--epr-dark-focus-bg-color");
        root.style.removeProperty("--epr-bg-color");
        root.style.removeProperty("--epr-reactions-bg-color");
        root.style.removeProperty("--epr-search-input-bg-color");
        root.style.removeProperty("--epr-category-label-bg-color");
        root.style.removeProperty("--epr-picker-border-color");
        root.style.removeProperty("--epr-text-color");
      };
    }, [theme, darkOuterBg, darkMidBg, darkSearchBg]);

    useEffect(() => {
      if (!showPicker) {
        return;
      }

      function onDocClick(e: MouseEvent) {
        if (!pickerRef.current) {
          return;
        }

        if (!pickerRef.current.contains(e.target as Node)) {
          setShowPicker(false);
        }
      }

      document.addEventListener("click", onDocClick);
      return () => document.removeEventListener("click", onDocClick);
    }, [showPicker]);

    useEffect(() => {
      resizeTextarea();
    }, [localDraft, resizeTextarea]);

    const handleEmojiClick = (emojiData: EmojiClickData) => {
      const emojiChar = (emojiData && emojiData.emoji) || "";
      // Insert emoji at cursor position
      const inputEl = inputRef.current;
      if (!inputEl) {
        // fallback: append
        const next = `${localDraft}${emojiChar}`;
        setLocalDraft(next);
        setDraft(to, next);
        setMessageBytes(calculateBytes(next));
        return;
      }

      const start = inputEl.selectionStart ?? localDraft.length;
      const end = inputEl.selectionEnd ?? localDraft.length;
      const next = `${localDraft.slice(0, start)}${emojiChar}${localDraft.slice(end)}`;
      setLocalDraft(next);
      setDraft(to, next);
      setMessageBytes(calculateBytes(next));

      // move cursor after inserted emoji
      requestAnimationFrame(() => {
        inputEl.focus();
        const pos = start + emojiChar.length;
        inputEl.setSelectionRange(pos, pos);
      });
    };

    // If the Input component is mocked in tests (not forwarding refs), fall back
    // to querying the DOM for the input element by test id or name.
    useEffect(() => {
      if (inputRef.current) return;
      const el = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="message-input-field"], textarea[name="messageInput"]',
      );
      if (el) inputRef.current = el;
    }, []);

    useEffect(() => {
      const nextDraft = getDraft(to);
      setLocalDraft(nextDraft);
      setMessageBytes(calculateBytes(nextDraft));
      autoInsertedMentionRef.current = undefined;

      let nextCompress = false;
      if (compressionPreferenceKey && typeof window !== "undefined" && window.localStorage) {
        try {
          nextCompress =
            window.localStorage.getItem(`compressionPrefs:${compressionPreferenceKey}`) === "true";
        } catch {
          nextCompress = false;
        }
      }

      updateCompress(nextCompress);
    }, [compressionPreferenceKey, getDraft, to, updateCompress]);

    useEffect(() => {
      if (compressionAutoSignal === undefined) {
        return;
      }

      updateCompress(true);
    }, [compressionAutoSignal, updateCompress]);

    useEffect(() => {
      if (!replyMentionToken) {
        return;
      }

      setLocalDraft((currentDraft) => {
        const previousAutoMention = autoInsertedMentionRef.current;
        const previousPrefix = previousAutoMention ? `${previousAutoMention} ` : undefined;
        const draftWithoutPreviousAutoMention =
          previousPrefix && currentDraft.startsWith(previousPrefix)
            ? currentDraft.slice(previousPrefix.length)
            : currentDraft;

        if (draftWithoutPreviousAutoMention.includes(replyMentionToken)) {
          autoInsertedMentionRef.current = replyMentionToken;
          return currentDraft;
        }

        const nextDraft =
          draftWithoutPreviousAutoMention.length > 0
            ? `${replyMentionToken} ${draftWithoutPreviousAutoMention}`
            : `${replyMentionToken} `;

        setDraft(to, nextDraft);
        setMessageBytes(calculateBytes(nextDraft));
        autoInsertedMentionRef.current = replyMentionToken;
        return nextDraft;
      });
    }, [replyMentionToken, replyTo?.messageId, setDraft, to]);

    // If parent requests opening the mention selector, focus input and open
    // the autocomplete with an empty query.
    useEffect(() => {
      if (!mentionOpen) return;

      requestAnimationFrame(() => {
        if (!inputRef.current) {
          const el = document.querySelector<HTMLTextAreaElement>(
            '[data-testid="message-input-field"], textarea[name="messageInput"]',
          );
          if (el) inputRef.current = el;
        }

        if (!inputRef.current) {
          onMentionHandled?.();
          return;
        }

        inputRef.current.focus();
        const pos = inputRef.current.value.length;
        inputRef.current.setSelectionRange(pos, pos);
        setCaretPos(pos);
        setForcedMentionQuery("");
        onMentionHandled?.();
      });
    }, [mentionOpen, onMentionHandled]);

    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const newValue = e.target.value;
      const byteLength = calculateBytes(newValue);

      if (byteLength <= maxBytes) {
        const previousAutoMention = autoInsertedMentionRef.current;
        if (previousAutoMention && !newValue.startsWith(`${previousAutoMention} `)) {
          autoInsertedMentionRef.current = undefined;
        }

        setLocalDraft(newValue);
        // update caret position if available
        const pos = e.target.selectionStart ?? null;
        setCaretPos(pos);
        setForcedMentionQuery(getActiveMentionQuery(newValue, pos));
        setMessageBytes(byteLength);
        setDraft(to, newValue);
      }
    };

    const handleSelectOrKey = (e?: React.KeyboardEvent | React.SyntheticEvent) => {
      if (!inputRef.current) return;
      const pos = inputRef.current.selectionStart ?? null;
      setCaretPos(pos);

      // If we're in forced-mention mode, update the query as the user types
      if (forcedMentionQuery !== null) {
        setForcedMentionQuery(getActiveMentionQuery(inputRef.current.value, pos));
        return;
      }

      // If user just released the '@' key, immediately open the mention selector
      // Use KeyboardEvent detection when possible
      let key: string | undefined;
      if (e && "key" in e) {
        key = (e as React.KeyboardEvent).key;
      }
      if (key === "@") {
        setForcedMentionQuery(getActiveMentionQuery(inputRef.current.value, pos));
      }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        // Enter may be confirming an IME candidate, including on WebKit.
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
          return;
        e.preventDefault();
        if (!e.repeat) e.currentTarget.form?.requestSubmit();
        return;
      }

      if (e.key === "@") {
        // Wait next frame so input value & caret are updated
        requestAnimationFrame(() => {
          if (!inputRef.current) return;
          const pos = inputRef.current.selectionStart ?? null;
          setCaretPos(pos);
          setForcedMentionQuery(getActiveMentionQuery(inputRef.current.value, pos));
        });
      }
    };

    // Handle composition end (useful for dead keys / Alt combinations on some layouts)
    const handleCompositionEnd = (_e: React.CompositionEvent<HTMLTextAreaElement>) => {
      requestAnimationFrame(() => {
        if (!inputRef.current) return;
        const pos = inputRef.current.selectionStart ?? null;
        setCaretPos(pos);
        setForcedMentionQuery(getActiveMentionQuery(inputRef.current.value, pos));
      });
    };

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (!localDraft.trim()) {
        return;
      }
      // Normalize mention tokens to @!hex (lowercase) so Android clients can detect them
      const normalized = localDraft.replace(
        /@!?([0-9A-Fa-f]{8})/g,
        (_m, g1) => `@!${g1.toLowerCase()}`,
      );

      // Reset bytes *before* sending (consider if onSend failure needs different handling)
      setMessageBytes(0);

      startTransition(() => {
        const payload = normalized.trim();
        if (!payload) return;
        if (compress) {
          onSend(payload, { compress });
        } else {
          onSend(payload);
        }
        onClearReply?.();
        setLocalDraft("");
        autoInsertedMentionRef.current = undefined;
        // ensure mention selector is closed and caret reset after send
        setForcedMentionQuery(null);
        setCaretPos(null);
        clearDraft(to);
      });
    };

    return (
      <div className="flex gap-2">
        <form className="w-full" name="messageInput" onSubmit={handleSubmit}>
          {replyTo && (
            <div className="mb-2 flex items-start justify-between rounded-xl border border-slate-300/70 bg-slate-100/80 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900/70">
              <div className="flex min-w-0 gap-2">
                <ReplyIcon className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-zinc-400" />
                <div className="min-w-0">
                  <div className="font-medium text-slate-800 dark:text-zinc-200">
                    {t("replyPreview.title", { defaultValue: "Replying" })}
                  </div>
                  <div className="truncate text-slate-500 dark:text-zinc-400">
                    {replyTo.message}
                  </div>
                </div>
              </div>
              <button
                type="button"
                aria-label={t("replyPreview.clear", {
                  defaultValue: "Clear reply",
                })}
                className="ml-3 shrink-0 text-slate-500 transition-colors hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white"
                onClick={onClearReply}
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>
          )}
          <div className="flex grow items-end gap-1 relative overflow-visible">
            <div className="w-full">
              <label className="sr-only" htmlFor={inputId}>
                {t("sendMessage.placeholder")}
              </label>
              <span className="sr-only" id={`${inputId}-shortcuts`}>
                {t("sendMessage.shortcuts")}
              </span>
              <textarea
                id={inputId}
                minLength={1}
                name="messageInput"
                enterKeyHint="send"
                aria-describedby={`${inputId}-shortcuts`}
                placeholder={t("sendMessage.placeholder")}
                autoComplete="off"
                value={localDraft}
                rows={1}
                onChange={handleInputChange}
                onSelect={handleSelectOrKey}
                onKeyUp={handleSelectOrKey}
                onKeyDown={handleKeyDown}
                onCompositionEnd={handleCompositionEnd}
                ref={inputRef}
                data-testid="message-input-field"
                className="max-h-40 min-h-10 w-full resize-none overflow-hidden rounded-3xl border border-slate-300 bg-transparent px-4 py-2.5 text-sm leading-5 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-500 dark:bg-[#2f2f2f] dark:text-slate-100 dark:focus:ring-slate-400 dark:focus:ring-offset-slate-600"
              />
            </div>
            {/* debug badge removed */}
            {/* Mention autocomplete positioned relative to input. Render when forced or when typing '@' */}
            {forcedMentionQuery !== null ? (
              <div className="absolute left-0 top-full w-full mt-1">
                <MentionAutocomplete
                  query={forcedMentionQuery}
                  anchorEl={inputRef.current}
                  onInsert={(mentionToken) => {
                    // Replace the active partial mention (including '@') if present,
                    // otherwise insert at caret.
                    const pos = caretPos ?? localDraft.length;
                    const before = localDraft.slice(0, pos);
                    const at = before.lastIndexOf("@");
                    let newDraft: string;
                    if (at >= 0 && (at === 0 || /\s/.test(before.charAt(at - 1)))) {
                      // replace from '@' through caret with mentionToken + space
                      const after = localDraft.slice(pos);
                      newDraft = `${localDraft.slice(0, at)}${mentionToken} ${after}`;
                    } else {
                      const after = localDraft.slice(pos);
                      newDraft = `${before}${mentionToken} ${after}`;
                    }
                    setLocalDraft(newDraft);
                    setDraft(to, newDraft);
                    autoInsertedMentionRef.current = mentionToken;
                    // place cursor after inserted mention
                    requestAnimationFrame(() => {
                      if (!inputRef.current) return;
                      const newPos = (at >= 0 ? at : before.length) + mentionToken.length + 1;
                      inputRef.current.focus();
                      inputRef.current.setSelectionRange(newPos, newPos);
                      setCaretPos(newPos);
                      setForcedMentionQuery(null);
                    });
                  }}
                />
              </div>
            ) : (
              caretPos !== null &&
              (() => {
                const before = localDraft.slice(0, caretPos);
                const at = before.lastIndexOf("@");
                const query = getActiveMentionQuery(localDraft, caretPos);
                if (query !== null && at >= 0) {
                  return (
                    <div className="absolute left-0 top-full w-full mt-1">
                      <MentionAutocomplete
                        query={query}
                        anchorEl={inputRef.current}
                        onInsert={(mentionToken) => {
                          // replace the partial mention with the full mention token + space
                          const after = localDraft.slice(caretPos);
                          const newDraft = `${localDraft.slice(0, at)}${mentionToken} ${after}`;
                          setLocalDraft(newDraft);
                          setDraft(to, newDraft);
                          autoInsertedMentionRef.current = mentionToken;
                          // place cursor after inserted mention
                          requestAnimationFrame(() => {
                            if (!inputRef.current) return;
                            const pos = at + mentionToken.length + 1;
                            inputRef.current.focus();
                            inputRef.current.setSelectionRange(pos, pos);
                            setCaretPos(pos);
                            // close node selector after selection
                            setForcedMentionQuery(null);
                          });
                        }}
                      />
                    </div>
                  );
                }
                return null;
              })()
            )}

            <label
              data-testid="byte-counter"
              htmlFor={inputId}
              className="flex items-center w-20 p-1 text-sm place-content-end max-md:hidden"
            >
              {messageBytes}/{maxBytes}
            </label>

            <label className="flex items-center gap-2 text-sm pr-2 max-md:hidden">
              <input
                type="checkbox"
                checked={compress}
                onChange={(e) => updateCompress(e.target.checked)}
                className="h-4 w-4"
              />
              <span className="select-none">
                {t("sendMessage.compress", { defaultValue: "Compress" })}
              </span>
            </label>

            <div className="relative max-md:hidden">
              <button
                type="button"
                aria-label={t("openEmojiPicker", {
                  defaultValue: "Open emoji picker",
                })}
                aria-expanded={showPicker}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowPicker((s) => !s);
                }}
                className="inline-flex items-center justify-center px-2.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus:outline-none dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-200 cursor-pointer rounded"
              >
                <span aria-hidden="true">😊</span>
              </button>

              {showPicker && (
                <div
                  ref={pickerRef}
                  role="dialog"
                  aria-label={t("openEmojiPicker", {
                    defaultValue: "Open emoji picker",
                  })}
                  tabIndex={-1}
                  className="message-emoji-picker-popover absolute right-0 bottom-12 z-50"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <div
                    // apply emoji-picker theme class so internal dark-mode selectors apply
                    className={
                      "emoji-picker-wrapper message-emoji-picker-shell border border-slate-200 dark:border-zinc-700 rounded-xl shadow-md p-2 backdrop-blur-sm " +
                      (pickerThemeClass || "")
                    }
                    style={(() => {
                      const pickerVars = {
                        // emoji-picker-react CSS variables to create layered backgrounds
                        ["--epr-bg-color"]: outerBg ?? undefined,
                        ["--epr-reactions-bg-color"]: midBg ?? undefined,
                        ["--epr-search-input-bg-color"]: searchBg ?? undefined,
                        ["--epr-search-input-bg-color-active"]: searchBg ?? undefined,
                        ["--epr-category-label-bg-color"]: midBg ?? undefined,
                        // also expose the dark-specific variables the picker expects when forcing dark
                        ["--epr-dark-bg-color"]: darkOuterBg,
                        ["--epr-dark-reactions-bg-color"]: darkMidBg,
                        ["--epr-dark-search-input-bg-color"]: darkSearchBg,
                      } as unknown as React.CSSProperties;

                      return pickerVars;
                    })()}
                  >
                    <EmojiPicker
                      onEmojiClick={handleEmojiClick}
                      autoFocusSearch={false}
                      searchDisabled={isMobileEmojiPicker}
                      previewConfig={{ showPreview: false }}
                      // force native emoji rendering to avoid external CDN image loads
                      emojiStyle={EmojiStyle.NATIVE}
                      theme={pickerTheme}
                      className="message-emoji-picker-compact"
                    />
                  </div>
                </div>
              )}
            </div>

            <Button
              type="submit"
              aria-label={t("sendMessage.sendButton")}
              aria-keyshortcuts="Enter"
              title={t("sendMessage.shortcuts")}
              variant="default"
              className="max-md:size-12 max-md:shrink-0 max-md:rounded-full max-md:bg-[#c82124] max-md:p-0 max-md:text-black max-md:hover:bg-[#d5282b] dark:max-md:bg-[#c82124] dark:max-md:text-black dark:max-md:hover:bg-[#d5282b]"
            >
              <SendIcon size={16} />
            </Button>
          </div>
        </form>
      </div>
    );
  },
);

// Inline fallback removed — rely on emoji-picker-react to render glyphs.
