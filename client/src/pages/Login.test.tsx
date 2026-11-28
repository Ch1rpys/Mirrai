// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { translate } from "@/i18n";

/**
 * The sign-in page (C8.3).
 *
 * The page itself is the ordinary sign-in form. What changed with the
 * first-run choice is where a *new* instance starts: with no account there
 * is nobody to sign in as, so the page hands over to `/setup` — except on
 * the manual-registration path, where the first-run page sends people here
 * with `?mode=register` and the sign-up form is exactly what they asked
 * for.
 */

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: "",
  setup: {
    data: { needsBootstrap: false } as { needsBootstrap: boolean } | undefined,
    isLoading: false,
    isError: false,
  },
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/login", state.navigate],
  useSearch: () => state.search,
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ auth: { me: { refetch: vi.fn() } } }),
    setup: { useQuery: () => state.setup },
  },
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

import Login from "./Login";

beforeEach(() => {
  state.navigate.mockReset();
  state.search = "";
  state.setup = { data: { needsBootstrap: false }, isLoading: false, isError: false };
});

describe("the sign-in page", () => {
  it("keeps the sign-in form when the instance already has an account", () => {
    render(<Login />);

    expect(screen.getByLabelText(translate("zh", "auth.username"))).toBeInTheDocument();
    expect(screen.getByLabelText(translate("zh", "auth.password"))).toBeInTheDocument();
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it("sends a first visit on an empty instance to the new-or-restore choice", async () => {
    state.setup = { data: { needsBootstrap: true }, isLoading: false, isError: false };

    render(<Login />);

    await waitFor(() => {
      expect(state.navigate).toHaveBeenCalledWith("/setup", { replace: true });
    });
  });

  it("keeps the sign-up form when the manual-registration path asks for it", async () => {
    /**
     * `MIRRAI_BOOTSTRAP_ADMIN=manual` makes "new" mean the sign-up form.
     * The first-run page links here with `?mode=register`; redirecting
     * back to `/setup` would make the two pages bounce for ever.
     */
    state.search = "?mode=register";
    state.setup = { data: { needsBootstrap: true }, isLoading: false, isError: false };

    render(<Login />);

    expect(
      screen.getByRole("button", { name: translate("zh", "auth.register") }),
    ).toBeInTheDocument();
    await waitFor(() => expect(state.navigate).not.toHaveBeenCalled());
  });
});
