// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n";

/**
 * The first-run choice page (C8.3).
 *
 * An empty instance asks "new or restore" before it has an account. The
 * "new" half calls the create route and shows the generated password once;
 * the "restore" half is the existing panel, which only accepts an empty
 * instance. A page reached on an instance that already has an account goes
 * back to the sign-in form.
 */

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  setup: {
    data: { needsBootstrap: true, firstRunAccount: "create" } as
      | { needsBootstrap: boolean; firstRunAccount: "create" | "register" }
      | undefined,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  },
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/setup", state.navigate],
}));

vi.mock("@/lib/trpc", () => ({
  trpc: { setup: { useQuery: () => state.setup } },
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

// The restore half is its own tested component; here it only has to
// appear when the other half of the choice is picked.
vi.mock("@/components/v6/RestoreBackupPanel", () => ({
  default: () => <div data-testid="restore-backup-panel" />,
}));

import Setup from "./Setup";

function zh(key: string, params?: Record<string, string | number>): string {
  return (translate as any)("zh", key, params) as string;
}

function createResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  state.setup = {
    data: { needsBootstrap: true, firstRunAccount: "create" },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  };
});

describe("the first-run choice page", () => {
  it("asks new or restore on an empty instance", () => {
    render(<Setup />);

    expect(screen.getByTestId("setup-page").textContent).toContain(zh("setup.title"));
    expect(screen.getByTestId("setup-new").textContent).toContain(zh("setup.newAction"));
    expect(screen.getByTestId("setup-restore").textContent).toContain(zh("setup.restoreAction"));
    // The restore panel itself is not drawn until its half is chosen.
    expect(screen.queryByTestId("restore-backup-panel")).toBeNull();
  });

  it("creates the administrator and shows the password once", async () => {
    const fetchMock = vi.fn(async () =>
      createResponse({
        ok: true,
        message: zh("setup.created"),
        username: "admin",
        password: "s3cret-generated",
        credentialsPath: "/data/first-run-credentials.txt",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<Setup />);
    await userEvent.click(screen.getByTestId("setup-new"));

    const panel = await screen.findByTestId("setup-credentials");
    expect(panel.textContent).toContain(zh("setup.credentialsTitle"));
    expect(screen.getByTestId("setup-username").textContent).toBe("admin");
    expect(screen.getByTestId("setup-password").textContent).toBe("s3cret-generated");
    expect(panel.textContent).toContain("/data/first-run-credentials.txt");
    expect(screen.getByRole("button", { name: zh("setup.goSignIn") })).toBeInTheDocument();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/setup/create-admin");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-mirrai-locale"]).toBe("zh");
  });

  it("shows the server's sentence when the account was not created", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        createResponse({ error: zh("setup.errorAlreadySetUp") }, false, 409),
      ),
    );

    render(<Setup />);
    await userEvent.click(screen.getByTestId("setup-new"));

    const error = await screen.findByTestId("setup-error");
    expect(error.textContent).toContain(zh("setup.errorAlreadySetUp"));
    expect(screen.queryByTestId("setup-credentials")).toBeNull();
  });

  it("falls back to its own sentence when the response carries none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => createResponse({}, false, 500)));

    render(<Setup />);
    await userEvent.click(screen.getByTestId("setup-new"));

    const error = await screen.findByTestId("setup-error");
    expect(error.textContent).toContain(zh("setup.createFailed"));
  });

  it("sends the manual-registration instance to the sign-up form instead of creating an account", async () => {
    state.setup = {
      data: { needsBootstrap: true, firstRunAccount: "register" },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(<Setup />);
    expect(screen.getByTestId("setup-new").textContent).toContain(zh("setup.registerAction"));
    await userEvent.click(screen.getByTestId("setup-new"));

    expect(state.navigate).toHaveBeenCalledWith("/login?mode=register");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reveals the restore panel when that half is chosen", async () => {
    render(<Setup />);
    await userEvent.click(screen.getByTestId("setup-restore"));

    expect(await screen.findByTestId("restore-backup-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("setup-new")).toBeNull();
  });

  it("goes back to the sign-in form once the instance has an account", async () => {
    state.setup = {
      data: { needsBootstrap: false, firstRunAccount: "create" },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };

    render(<Setup />);

    await waitFor(() => expect(state.navigate).toHaveBeenCalledWith("/login", { replace: true }));
  });

  it("lets the operator retry when the instance could not be checked", async () => {
    const refetch = vi.fn();
    state.setup = {
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    };

    render(<Setup />);
    expect(screen.getByTestId("setup-check-failed").textContent).toContain(
      zh("setup.checkFailed"),
    );
    await userEvent.click(screen.getByRole("button", { name: zh("setup.retry") }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
