// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n";

const confirm = vi.fn();
const apply = vi.fn();
const cancel = vi.fn();
const refetch = vi.fn();
const navigate = vi.fn();

let status: {
  fileId: number;
  personaId: number;
  parseStatus: string | null;
  parseReport: Record<string, unknown> | null;
  originalName: string;
  fileType: string;
  fileSize: number;
} | undefined;
let preview: {
  status: string;
  total: number;
  records: Array<{ timestamp: string | null; speaker: string; content: string; kind: string; lineNo: number }>;
  report: Record<string, unknown>;
} | undefined;
let statusError: { message: string } | null = null;
/** Every input the preview query was rendered with, newest last. */
let previewInputs: Array<Record<string, unknown>> = [];

vi.mock("@/lib/trpc", () => ({
  trpc: {
    import: {
      status: {
        useQuery: () => ({ data: status, error: statusError, refetch }),
      },
      formats: {
        useQuery: () => ({
          data: [
            { id: "generic-line", label: "一行一条" },
            { id: "wechat-txt-2line", label: "微信两行" },
            { id: "column-map", label: "按列对应" },
            { id: "monologue", label: "TA 写的信、日记、文章" },
          ],
        }),
      },
      preview: {
        useQuery: (input: Record<string, unknown>) => {
          previewInputs.push(input);
          return { data: preview };
        },
      },
      confirm: {
        useMutation: () => ({ mutateAsync: confirm, isPending: false }),
      },
      resume: {
        useMutation: () => ({ mutateAsync: apply, mutate: apply, isPending: false }),
      },
      cancel: {
        useMutation: () => ({ mutate: cancel, isPending: false }),
      },
    },
  },
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/upload/1", navigate],
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

import ImportWizard from "./ImportWizard";

function fileStatus(parseStatus: string, parseReport: Record<string, unknown> | null = null) {
  return {
    fileId: 11,
    personaId: 5,
    parseStatus,
    parseReport,
    originalName: "chat.txt",
    fileType: "chat_txt",
    fileSize: 120,
  };
}

describe("the import wizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    previewInputs = [];
    statusError = null;
    preview = undefined;
    status = fileStatus("detecting", { progress: 12, written: 4 });
    confirm.mockResolvedValue({ status: "done", written: 2 });
    apply.mockResolvedValue({ status: "needs_roles", written: 0 });
  });

  it("shows a progress bar while detecting", () => {
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
    expect(screen.getByText(translate("zh", "importWizard.detecting"))).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByText(translate("zh", "importWizard.progress", { written: 4 }))).toBeTruthy();
  });

  it("offers a format list when the file was not recognised", () => {
    status = fileStatus("needs_format", { rawTable: { headers: ["a", "b", "c"], rows: [["1", "2", "3"]] } });
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
    expect(screen.getByText(translate("zh", "importWizard.unknownFormat"))).toBeTruthy();
    expect(screen.getByLabelText(translate("zh", "importWizard.formatLabel"))).toBeTruthy();
    expect(screen.getByRole("button", { name: translate("zh", "importWizard.columnMap") })).toBeTruthy();
  });

  it("explains what a monologue can and cannot tell the persona, and imports it without roles", async () => {
    const user = userEvent.setup();
    status = fileStatus("needs_format");
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);

    const select = screen.getByLabelText(translate("zh", "importWizard.formatLabel"));
    await user.selectOptions(select, "monologue");

    // The explanation is the one the manual promises, before any row is
    // written.
    expect(screen.getByText(translate("zh", "importWizard.monologueTitle"))).toBeTruthy();
    expect(
      screen.getByText(translate("zh", "importWizard.monologueNote", { name: "小满" })),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: translate("zh", "importWizard.useFormat") }),
    );
    expect(apply).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 11, format: "monologue" }),
    );
    // A monologue has no two sides, so nothing asks for them.
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lists the conversations in a multi-chat file and resumes with the chosen one", async () => {
    const user = userEvent.setup();
    status = fileStatus("needs_chat", {
      chats: [
        { id: "a.txt", title: "a.txt", count: 2 },
        { id: "b.txt", title: "b.txt", count: 1 },
      ],
    });
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
    expect(screen.getByText(translate("zh", "importWizard.chatPrompt"))).toBeTruthy();
    const choices = screen.getAllByRole("radio");
    expect(choices).toHaveLength(2);
    const continueButton = screen.getByRole("button", { name: translate("zh", "importWizard.continue") });
    expect(continueButton).toBeDisabled();

    await user.click(choices[1]);
    expect(continueButton).not.toBeDisabled();
    await user.click(continueButton);

    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ fileId: 11, chatId: "b.txt" }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("disables continue until both sides are named, then confirms them", async () => {
    const user = userEvent.setup();
    status = fileStatus("needs_roles", {
      format: "generic-line",
      speakers: [
        { name: "小满", count: 3 },
        { name: "阿树", count: 2 },
      ],
    });
    preview = {
      status: "ok",
      total: 5,
      records: [
        { timestamp: "2022-03-01T12:00:00.000Z", speaker: "小满", content: "在吗", kind: "text", lineNo: 1 },
      ],
      report: { format: "generic-line", roleCounts: { user: 2, assistant: 3 } },
    };
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);

    const continueButton = screen.getByRole("button", { name: translate("zh", "importWizard.continue") });
    expect(continueButton).toBeDisabled();

    const them = screen.getByRole("group", { name: /小满/ });
    const me = screen.getByRole("group", { name: /阿树/ });
    await user.click(within(them).getByRole("radio", { name: translate("zh", "importWizard.role.them") }));
    expect(continueButton).toBeDisabled();
    await user.click(within(me).getByRole("radio", { name: translate("zh", "importWizard.role.me") }));

    expect(continueButton).not.toBeDisabled();
    expect(screen.getByText(translate("zh", "importWizard.previewTitle"))).toBeTruthy();
    await user.click(continueButton);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toMatchObject({
      fileId: 11,
      format: "generic-line",
      me: ["阿树"],
      them: ["小满"],
    });
  });

  it("starts from a guessed pair and still waits for confirm", async () => {
    const user = userEvent.setup();
    status = fileStatus("needs_roles", {
      format: "generic-line",
      suggested: { me: ["阿树"], them: ["小满"] },
      speakers: [
        { name: "小满", count: 3 },
        { name: "阿树", count: 2 },
      ],
    });
    preview = {
      status: "ok",
      total: 5,
      records: [
        { timestamp: "2022-03-01T12:00:00.000Z", speaker: "小满", content: "在吗", kind: "text", lineNo: 1 },
      ],
      report: { format: "generic-line" },
    };
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
    const continueButton = screen.getByRole("button", { name: translate("zh", "importWizard.continue") });
    expect(continueButton).not.toBeDisabled();
    expect(screen.getByText(translate("zh", "importWizard.previewTitle"))).toBeTruthy();
    await user.click(continueButton);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      me: ["阿树"],
      them: ["小满"],
    }));
    expect(apply).not.toHaveBeenCalled();
  });

  it("sends group mode with the preview and the confirm only while the group box is ticked", async () => {
    const user = userEvent.setup();
    status = fileStatus("needs_roles", {
      format: "generic-line",
      speakers: [
        { name: "小满", count: 2 },
        { name: "阿树", count: 2 },
        { name: "琪琪", count: 2 },
      ],
    });
    preview = {
      status: "ok",
      total: 6,
      records: [
        { timestamp: "2022-03-01T12:00:00.000Z", speaker: "琪琪", content: "我在呢", kind: "text", lineNo: 1 },
      ],
      report: { format: "generic-line", roleCounts: { user: 2, assistant: 2, other: 2 } },
    };
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);

    const them = screen.getByRole("group", { name: /小满/ });
    const me = screen.getByRole("group", { name: /阿树/ });
    await user.click(within(them).getByRole("radio", { name: translate("zh", "importWizard.role.them") }));
    await user.click(within(me).getByRole("radio", { name: translate("zh", "importWizard.role.me") }));

    // The third speaker is still a choice, and stays "other".
    const other = screen.getByRole("group", { name: /琪琪/ });
    expect(
      within(other).getByRole("radio", { name: translate("zh", "importWizard.role.other") }),
    ).not.toBeChecked();

    const groupBox = screen.getByRole("checkbox", {
      name: translate("zh", "importWizard.groupImport"),
    });
    expect(screen.getByText(translate("zh", "importWizard.groupImportNote"))).toBeTruthy();
    expect(groupBox).not.toBeChecked();

    const continueButton = screen.getByRole("button", { name: translate("zh", "importWizard.continue") });

    // Unticked: neither the preview request nor the confirm payload has
    // a mode, so the ordinary private import is untouched.
    await user.click(continueButton);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).not.toHaveProperty("mode");
    expect(previewInputs[previewInputs.length - 1]).not.toHaveProperty("mode");

    // Ticked: the checkbox asks the server for a group import, and the
    // roles themselves do not change.
    await user.click(groupBox);
    expect(groupBox).toBeChecked();
    expect(previewInputs[previewInputs.length - 1]).toMatchObject({
      fileId: 11,
      mode: "group",
      me: ["阿树"],
      them: ["小满"],
    });

    await user.click(continueButton);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][0]).toMatchObject({
      fileId: 11,
      format: "generic-line",
      me: ["阿树"],
      them: ["小满"],
      mode: "group",
    });
  });

  it("replaces a phone number in the preview table when that box is ticked", async () => {
    const user = userEvent.setup();
    status = fileStatus("needs_roles", {
      format: "generic-line",
      speakers: [
        { name: "小满", count: 1 },
        { name: "阿树", count: 1 },
      ],
    });
    preview = {
      status: "ok",
      total: 1,
      records: [
        { timestamp: "2022-03-01T12:00:00.000Z", speaker: "小满", content: "打 13800138000", kind: "text", lineNo: 1 },
      ],
      report: { format: "generic-line", roleCounts: { user: 1, assistant: 1 } },
    };
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);

    const them = screen.getByRole("group", { name: /小满/ });
    const me = screen.getByRole("group", { name: /阿树/ });
    await user.click(within(them).getByRole("radio", { name: translate("zh", "importWizard.role.them") }));
    await user.click(within(me).getByRole("radio", { name: translate("zh", "importWizard.role.me") }));

    expect(screen.getByText("打 13800138000")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: translate("zh", "importWizard.redactPhones") }));
    expect(screen.getByText("打 [phone]")).toBeTruthy();
    expect(screen.queryByText("打 13800138000")).toBeNull();
  });

  it("sends the redaction switches when a paused import is resumed", async () => {
    const user = userEvent.setup();
    status = fileStatus("needs_roles", {
      format: "generic-line",
      speakers: [
        { name: "小满", count: 1 },
        { name: "阿树", count: 1 },
      ],
    });
    preview = {
      status: "ok",
      total: 1,
      records: [
        { timestamp: "2022-03-01T12:00:00.000Z", speaker: "小满", content: "打 13800138000", kind: "text", lineNo: 1 },
      ],
      report: { format: "generic-line", roleCounts: { user: 1, assistant: 1 } },
    };
    const { rerender } = render(
      <ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />,
    );

    const them = screen.getByRole("group", { name: /小满/ });
    const me = screen.getByRole("group", { name: /阿树/ });
    await user.click(within(them).getByRole("radio", { name: translate("zh", "importWizard.role.them") }));
    await user.click(within(me).getByRole("radio", { name: translate("zh", "importWizard.role.me") }));
    await user.click(screen.getByRole("checkbox", { name: translate("zh", "importWizard.redactPhones") }));
    await user.click(screen.getByRole("button", { name: translate("zh", "importWizard.continue") }));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      redaction: { phones: true, ids: false, emails: false, cards: false, names: [] },
    }));

    // The server answers that the file holds several conversations, so
    // the same card now asks which one. The switches ticked above have
    // to travel with the resume, or the report it re-parses and stores
    // is written without them.
    status = fileStatus("needs_chat", {
      format: "generic-line",
      chats: [
        { id: "a.txt", title: "a.txt", count: 2 },
        { id: "b.txt", title: "b.txt", count: 1 },
      ],
    });
    rerender(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);

    const choices = screen.getAllByRole("radio");
    expect(choices).toHaveLength(2);
    await user.click(choices[1]);
    await user.click(screen.getByRole("button", { name: translate("zh", "importWizard.continue") }));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({
      fileId: 11,
      chatId: "b.txt",
      redaction: { phones: true, ids: false, emails: false, cards: false, names: [] },
    }));
  });

  it("says how many rows were added when the import is done", () => {
    status = fileStatus("done", {
      written: 12,
      existing: 3,
      roleCounts: { user: 5, assistant: 7 },
    });
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
    expect(screen.getByText(translate("zh", "importWizard.done", {
      added: 12,
      theirs: 7,
      name: "小满",
      existing: 3,
    }))).toBeTruthy();
  });

  it("shows the reason and a retry when the import failed", () => {
    status = fileStatus("failed", { failedReason: "the disk was gone" });
    render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
    expect(screen.getByText(/the disk was gone/)).toBeTruthy();
    expect(screen.getByRole("button", { name: translate("zh", "importWizard.retry") })).toBeTruthy();
  });

  it("tells an iPhone reader that the share sheet cannot hand the file over", () => {
    const original = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      configurable: true,
    });
    try {
      render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
      expect(screen.getByText(translate("zh", "importWizard.iosShareNote"))).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, "userAgent", { value: original, configurable: true });
    }
  });

  it("does not show the iPhone note on a desktop browser", () => {
    const original = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36",
      configurable: true,
    });
    try {
      render(<ImportWizard fileId={11} personaName="小满" timezone="Asia/Shanghai" />);
      expect(screen.queryByText(translate("zh", "importWizard.iosShareNote"))).toBeNull();
    } finally {
      Object.defineProperty(navigator, "userAgent", { value: original, configurable: true });
    }
  });
});
