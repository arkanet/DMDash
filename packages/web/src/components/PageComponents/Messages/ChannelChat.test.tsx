import { render, screen } from "@testing-library/react";
import type { Message } from "@core/stores/messageStore/types";
import { expect, it, vi } from "vitest";
import { ChannelChat } from "./ChannelChat";

vi.mock("@core/stores", () => ({ useNodeDB: () => ({ getMyNode: () => ({ num: 1 }) }) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "it-IT" }, t: (key: string) => key }),
}));
vi.mock("./MessageItem.tsx", () => ({
  MessageItem: ({ message }: { message: Message }) => <li>{message.messageId}</li>,
}));

it("keeps archived packets without a clock separate from dated replies", () => {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const messages = [0, today.getTime(), 5000, yesterday.getTime()].map(
    (date, messageId) => ({ date, messageId, from: 2 }) as Message,
  );
  render(<ChannelChat messages={messages} />);
  // The list uses flex-col-reverse, with newest messages first in the DOM.
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "1",
    "unit.day.today",
    "3",
    "unit.day.yesterday",
    "0",
    "2",
    "unit.day.unknown",
  ]);
});
