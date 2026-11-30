// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n";

/**
 * The mirror (C4.1).
 *
 * Five blocks, each about the user's own side; a block with no
 * measurement is not shown, and every example points back at the line it
 * came from. There is no "you should" anywhere.
 */
const navigate = vi.fn();
let mirror: any = null;

vi.mock("@/lib/trpc", () => ({
  trpc: {
    persona: {
      get: { useQuery: () => ({ data: { id: 5, name: "小满" }, isLoading: false, isError: false, refetch: vi.fn() }) },
    },
    style: {
      get: { useQuery: () => ({ data: { profile: { mirror } }, isLoading: false, isError: false, refetch: vi.fn() }) },
    },
  },
}));

vi.mock("wouter", () => ({
  useParams: () => ({ id: "5" }),
  useLocation: () => ["/persona/5/mirror", navigate],
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

import Mirror from "./Mirror";

const full = {
  shortReplies: [
    { text: "嗯", n: 6, nextState: { distant: 6 }, nextGapMedianSec: 3600, exampleIds: [12, 13] },
  ],
  goingShort: { episodes: 2, byBand: { evening: 2 }, exampleIds: [21] },
  myDelay: {
    samples: 60,
    resolution: "second",
    buckets: {
      night: { n: 40, mu: Math.log(127), sigma: 0.8, medianSec: 127 },
    },
  },
  myDelayExampleIds: [31],
  repairBy: { me: 2, them: 4 },
  repairExampleIds: [41, 42],
  starts: { me: 80, them: 80 },
  startExampleIds: [51, 52],
};

describe("the mirror", () => {
  it("shows the five blocks", () => {
    mirror = full;
    render(<Mirror />);
    expect(screen.getByText("你常回的短句")).toBeInTheDocument();
    expect(screen.getByText("你也有突然变短的时候")).toBeInTheDocument();
    expect(screen.getByText("你回消息的快慢")).toBeInTheDocument();
    expect(screen.getByText("吵架之后先开口的")).toBeInTheDocument();
    expect(screen.getByText("每个场景谁先开口")).toBeInTheDocument();
    expect(
      screen.getByText(/你回「嗯」有 6 次。抽到并标了情绪的下一轮共 6 次，其中 6 次被标成「疏离」。/),
    ).toBeInTheDocument();
    expect(screen.getByText(/你 2 次，小满 4 次/)).toBeInTheDocument();
  });

  it("gives every block an example list", () => {
    mirror = full;
    render(<Mirror />);
    expect(screen.getAllByRole("button", { name: translate("zh", "mirror.example") }).length)
      .toBeGreaterThanOrEqual(5);
  });

  it("points an example back at the record line", async () => {
    mirror = full;
    const user = userEvent.setup();
    render(<Mirror />);
    await user.click(screen.getAllByRole("button", { name: translate("zh", "mirror.example") })[0]);
    expect(navigate).toHaveBeenCalledWith("/persona/5/records?at=12");
  });

  it("says the follow-up cannot be measured when nothing is labelled", () => {
    // An undistilled persona has short replies but no emotion labels, so
    // the old sentence printed a zero as if it had been measured.
    mirror = {
      ...full,
      shortReplies: [
        { text: "嗯", n: 6, nextState: {}, nextGapMedianSec: 3600, exampleIds: [12, 13] },
      ],
    };
    render(<Mirror />);
    expect(
      screen.getByText(translate("zh", "mirror.shortNoLabels", { text: "嗯", n: 6 })),
    ).toBeInTheDocument();
    expect(screen.queryByText(/其中 0 次之后/)).toBeNull();
  });

  it("keeps the measured sentence where the turns are labelled", () => {
    mirror = {
      ...full,
      shortReplies: [
        { text: "好。", n: 8, nextState: { distant: 3 }, nextGapMedianSec: 900, exampleIds: [14] },
      ],
    };
    render(<Mirror />);
    expect(
      screen.getByText(/你回「好。」有 8 次。抽到并标了情绪的下一轮共 3 次，其中 3 次被标成「疏离」。/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/量不出来/)).toBeNull();
  });

  /**
   * The old sentence read a zero as a verdict.
   *
   * "其中 k 次之后，TA 的话变少了" took k from the sampled "distant"
   * labels, so a reply whose labelled follow-ups were all warm printed
   * "其中 0 次之后，TA 的话变少了" — a claim about their words made
   * from a label that does not measure words. The rewrite says what was
   * actually counted, with its denominator.
   */
  it("says what the labelled follow-ups were, not what was not measured", () => {
    mirror = {
      ...full,
      shortReplies: [
        { text: "还没", n: 10, nextState: { warm: 3, melancholy: 2 }, nextGapMedianSec: 38, exampleIds: [15] },
      ],
    };
    render(<Mirror />);
    expect(
      screen.getByText(/你回「还没」有 10 次。抽到并标了情绪的下一轮共 5 次，没有一次被标成「疏离」。/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/其中 0 次之后/)).toBeNull();
    expect(screen.queryByText(/的话变少了/)).toBeNull();
  });

  /**
   * "Half within X" has to cover the median it describes.
   *
   * Math.round(127 / 60) printed "2 minutes" and called it the bound
   * half the replies fell within; half of them took longer than that.
   */
  it.each([
    [64, "1 分 4 秒"],
    [127, "2 分 7 秒"],
    [222, "3 分 42 秒"],
  ])("prints the measured bound of a %ss median exactly", (medianSec, expected) => {
    mirror = {
      ...full,
      myDelay: {
        samples: 60,
        resolution: "second",
        buckets: { night: { n: 40, mu: Math.log(medianSec), sigma: 0.8, medianSec } },
      },
    };
    render(<Mirror />);
    expect(screen.getByText(new RegExp(`一半在 ${expected} 之内`))).toBeInTheDocument();
    expect(screen.queryByText(/2 分钟/)).toBeNull();
  });

  it("does not show a block it could not measure", () => {
    mirror = { shortReplies: [], goingShort: { episodes: 0, byBand: {}, exampleIds: [] }, myDelay: null, myDelayExampleIds: [], repairBy: null, repairExampleIds: [], starts: { me: 3, them: 4 }, startExampleIds: [] };
    render(<Mirror />);
    expect(screen.getByText("每个场景谁先开口")).toBeInTheDocument();
    expect(screen.queryByText("你常回的短句")).toBeNull();
    expect(screen.queryByText("你回消息的快慢")).toBeNull();
    expect(screen.queryByText("吵架之后先开口的")).toBeNull();
  });

  it("says when the record is too thin", () => {
    mirror = null;
    render(<Mirror />);
    expect(screen.getByText(translate("zh", "mirror.empty"))).toBeInTheDocument();
  });
});
