// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n";

const mutate = vi.fn();

const settingsState: { data: any } = {
  data: { layers: { abPairs: false } },
};

vi.mock("@/lib/trpc", () => ({
  trpc: {
    persona: {
      getSettings: {
        useQuery: () => ({
          data: settingsState.data,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      updateSettings: {
        useMutation: () => ({ mutate, isPending: false }),
      },
    },
    chat: {
      voices: {
        useQuery: () => ({ data: { voices: [], enabled: true, engine: "edge", leavesMachine: true } }),
      },
    },
    style: {
      get: {
        useQuery: () => ({
          data: {
            profile: {
              routine: { days: 80, sleep: { startMin: 0, endMin: 450 } },
              voice: {
                samples: 12,
                rate: 0.1,
                durationSec: { median: 12, p90: 20 },
                byState: { warm: { rate: 0.1, turns: 80 } },
                afterMyVoiceRate: 0.4,
              },
              doubleText: {
                samples: 30,
                opportunities: 40,
                rate: 0.75,
                waitSec: { p25: 480, median: 540, p75: 600 },
                lines: [{ text: "人呢", n: 21 }, { text: "？", n: 9 }],
              },
            },
          },
          isLoading: false,
        }),
      },
    },
  },
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

import PersonaSwitches from "./PersonaSwitches";

describe("the persona switches section", () => {
  it("renders the heading, the free length cap, and the costly A/B switch", () => {
    render(<PersonaSwitches personaId={5} name="小满" />);
    expect(screen.getByText("这个分身的开关")).toBeInTheDocument();
    expect(
      screen.getByText("上面一组不多花钱，有记录就会生效。下面一组会多花钱、多等一会儿，或者需要联网，所以默认关着。"),
    ).toBeInTheDocument();
    expect(screen.getByText("开口前先看几句 小满 的原话")).toBeInTheDocument();
    expect(screen.getByText("「晚安」「在吗」这类话，直接用 小满 的原话回")).toBeInTheDocument();
    expect(screen.getByText("聊久了也别跑偏")).toBeInTheDocument();
    expect(screen.getByText("不让它写得比 小满 长")).toBeInTheDocument();
    expect(screen.getByText("按 小满 的标点习惯收尾")).toBeInTheDocument();
    expect(screen.getByText("做同一件事时，照 小满 做过的样子")).toBeInTheDocument();
    expect(screen.getByText("小满 的情绪按 小满 的节奏变")).toBeInTheDocument();
    expect(screen.getByText("小满 会自己说「我先睡了」")).toBeInTheDocument();
    expect(screen.getByText("小满 可以发 小满 用过的表情")).toBeInTheDocument();
    expect(screen.getByText("小满 聊到某件事时可以发那张照片")).toBeInTheDocument();
    expect(screen.getByText("可以和 小满 打电话")).toBeInTheDocument();
    expect(screen.getByText("小满 有时候发语音")).toBeInTheDocument();
    expect(screen.getByText("分身提到往事时，标出记录里有没有")).toBeInTheDocument();
    expect(screen.getByText("偶尔让我二选一")).toBeInTheDocument();
    expect(screen.getByText("先想好说什么，再用 小满 的话说")).toBeInTheDocument();
    expect(screen.getByText("提到了记录里没有的往事，就让它重说")).toBeInTheDocument();
    expect(screen.getByText("聊到某件事时，照 小满 喜欢或讨厌的样子说")).toBeInTheDocument();
    expect(screen.getByText("小满 可以晚点回")).toBeInTheDocument();
    expect(screen.getByText("最多等多久")).toBeInTheDocument();
    expect(screen.getByText("小满 偶尔会打错字再补一句、撤回、拍一拍")).toBeInTheDocument();
    expect(screen.getByText("聊到一半我不回了，小满 可以追一句")).toBeInTheDocument();
  });

  it("offers the local adapter tone reference as a persona switch", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    expect(screen.getByText("让本地适配器只参考语气")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /让本地适配器只参考语气/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { adapterVoice: true },
    });
  });

  it("turns voice notes on and says the voice leaves the machine on Edge", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /小满 有时候发语音/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { voiceNotes: true } },
    });
    expect(screen.getByText(/文字会发给他们/)).toBeInTheDocument();
    expect(screen.getByText(/每 10 轮里有 1 轮是语音/)).toBeInTheDocument();
  });

  it("turns the A/B pair on", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /偶尔让我二选一/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { abPairs: true } },
    });
  });

  it("turns the three small tools on (C9.4)", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(
      screen.getByRole("checkbox", { name: /小满 可以做几件小事/ }),
    );
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { tools: true } },
    });
  });

  it("turns stickers off", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /小满 可以发 小满 用过的表情/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { stickers: false } },
    });
  });

  it("turns real photos on", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(
      screen.getByRole("checkbox", { name: /小满 聊到某件事时可以发那张照片/ }),
    );
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { photos: true } },
    });
    expect(
      screen.getByText("只发你上传过、并且挂在记忆上的真照片。不生成任何图片。"),
    ).toBeInTheDocument();
  });

  it("turns phone mode on", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /可以和 小满 打电话/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { callMode: true } },
    });
    expect(screen.getByText(/比打字贵，也慢一点/)).toBeInTheDocument();
  });

  it("turns two-stage generation on", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /先想好说什么，再用 小满 的话说/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { twoStage: true } },
    });
  });

  it("turns fact annotation off", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /分身提到往事时，标出记录里有没有/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { factAnnotate: false } },
    });
  });

  it("turns fact rewrite on", async () => {
    const user = userEvent.setup();
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /提到了记录里没有的往事，就让它重说/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { factRewrite: true } },
    });
  });

  it("turns late replies on and saves the wait cap", async () => {
    const user = userEvent.setup();
    settingsState.data = { layers: { abPairs: false } };
    const { unmount } = render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /小满 可以晚点回/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { timing: { asyncDelivery: true } },
    });
    expect(screen.getByRole("spinbutton", { name: "最多等多久" })).toBeDisabled();
    unmount();

    settingsState.data = {
      layers: {},
      timing: { asyncDelivery: true, maxDelayMinutes: 30 },
    };
    render(<PersonaSwitches personaId={5} name="小满" />);
    const cap = screen.getByRole("spinbutton", { name: "最多等多久" });
    expect(cap).not.toBeDisabled();
    fireEvent.change(cap, { target: { value: "45" } });
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { timing: { maxDelayMinutes: 45 } },
    });
    settingsState.data = { layers: { abPairs: false } };
  });

  it("keeps sleep off until late replies are on, then saves the switch", async () => {
    const user = userEvent.setup();
    settingsState.data = { layers: { abPairs: false } };
    const { unmount } = render(<PersonaSwitches personaId={5} name="小满" />);
    expect(screen.getByRole("checkbox", { name: /小满 睡觉的时候不回/ })).toBeDisabled();
    unmount();

    settingsState.data = {
      layers: {},
      timing: { asyncDelivery: true, sleep: false },
    };
    render(<PersonaSwitches personaId={5} name="小满" />);
    const box = screen.getByRole("checkbox", { name: /小满 睡觉的时候不回/ });
    expect(box).not.toBeDisabled();
    expect(screen.getByText(/00:00/)).toBeInTheDocument();
    expect(screen.getByText(/07:30/)).toBeInTheDocument();
    await user.click(box);
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { timing: { sleep: true } },
    });
    settingsState.data = { layers: { abPairs: false } };
  });

  it("keeps follow-up off until late replies are on, then saves the switch", async () => {
    const user = userEvent.setup();
    settingsState.data = { layers: { abPairs: false } };
    const { unmount } = render(<PersonaSwitches personaId={5} name="小满" />);
    expect(screen.getByRole("checkbox", { name: /聊到一半我不回了，小满 可以追一句/ })).toBeDisabled();
    expect(screen.getByText(/人呢/)).toBeInTheDocument();
    unmount();

    settingsState.data = {
      layers: {},
      timing: { asyncDelivery: true, followUp: false },
    };
    render(<PersonaSwitches personaId={5} name="小满" />);
    const box = screen.getByRole("checkbox", { name: /聊到一半我不回了，小满 可以追一句/ });
    expect(box).not.toBeDisabled();
    await user.click(box);
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { timing: { followUp: true } },
    });
    settingsState.data = { layers: { abPairs: false } };
  });

  it("leaves the mined stances off by default and stores an explicit on (D3)", async () => {
    const user = userEvent.setup();
    settingsState.data = { layers: { abPairs: false } };
    const { unmount } = render(<PersonaSwitches personaId={5} name="小满" />);
    const box = screen.getByRole("checkbox", { name: /聊到某件事时，照 小满 喜欢或讨厌的样子说/ });
    // Missing in the stored settings means off: the switch has to show the
    // product default honestly, not pretend it is on.
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { layers: { stances: true } },
    });
    unmount();

    settingsState.data = { layers: { stances: true } };
    render(<PersonaSwitches personaId={5} name="小满" />);
    expect(screen.getByRole("checkbox", { name: /聊到某件事时，照 小满 喜欢或讨厌的样子说/ })).toBeChecked();
    settingsState.data = { layers: { abPairs: false } };
  });

  it("turns the recall quirks on", async () => {
    const user = userEvent.setup();
    settingsState.data = { layers: { abPairs: false } };
    render(<PersonaSwitches personaId={5} name="小满" />);
    await user.click(screen.getByRole("checkbox", { name: /小满 偶尔会打错字再补一句、撤回、拍一拍/ }));
    expect(mutate).toHaveBeenCalledWith({
      id: 5,
      patch: { timing: { recall: true } },
    });
  });
});
