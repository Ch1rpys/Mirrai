import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/Wordmark";
import PageLoader from "@/components/PageLoader";
import RestoreBackupPanel from "@/components/v6/RestoreBackupPanel";
import { trpc } from "@/lib/trpc";
import { useLocale } from "@/contexts/LocaleContext";
import { ArrowLeft } from "lucide-react";

/**
 * The first-run choice page (C8.3).
 *
 * A completely new instance has no account, and the two ways to get one
 * are not the same operation: "new" creates a local administrator, while
 * "restore" replaces the whole database with a backup — and that is only
 * allowed while there is no account. So the choice comes first, and the
 * boot no longer creates an administrator before it.
 *
 * In `MIRRAI_BOOTSTRAP_ADMIN=manual` the "new" half is the ordinary
 * sign-up form; the app does not generate a password for the operator
 * there. Everything else is the same page.
 */

/** What the create route answers: the credentials once, or an error sentence. */
type CreateResponse = {
  ok?: unknown;
  message?: unknown;
  error?: unknown;
  username?: unknown;
  password?: unknown;
  credentialsPath?: unknown;
};

type Credentials = { username: string; password: string; credentialsPath: string | null };

export default function Setup() {
  const { t, locale } = useLocale();
  const [, navigate] = useLocation();
  const [showRestore, setShowRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [copied, setCopied] = useState(false);

  /**
   * The public setup probe: whether there is any account at all, and
   * which "new" means here.
   */
  const setup = trpc.setup.useQuery(undefined, { retry: 1 });

  // An instance that already has an account has nothing to ask. The
  // credentials are the exception: right after creating the account the
  // probe would say "set up", and the page must not throw away the one
  // chance to show the password.
  useEffect(() => {
    if (credentials) return;
    if (setup.data && !setup.data.needsBootstrap) navigate("/login", { replace: true });
  }, [setup.data, credentials, navigate]);

  async function createAccount() {
    setError(null);
    if (setup.data?.firstRunAccount === "register") {
      navigate("/login?mode=register");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/setup/create-admin", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          // The server's own words come back in the reader's language.
          "x-mirrai-locale": locale,
        },
        body: "{}",
      });
      let body: CreateResponse | null = null;
      try {
        body = (await response.json()) as CreateResponse;
      } catch {
        // A body that is not JSON still leaves the status and the fallback.
      }
      if (!response.ok || body?.ok !== true) {
        setError(
          typeof body?.error === "string" && body.error ? body.error : t("setup.createFailed"),
        );
        return;
      }
      setCredentials({
        username: typeof body?.username === "string" ? body.username : "",
        password: typeof body?.password === "string" ? body.password : "",
        credentialsPath:
          typeof body?.credentialsPath === "string" ? body.credentialsPath : null,
      });
    } catch {
      setError(t("setup.createFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function copyPassword() {
    if (!credentials) return;
    try {
      await navigator.clipboard.writeText(credentials.password);
      setCopied(true);
    } catch {
      // No clipboard (an old browser, or an insecure context): the
      // password is on screen and in the credentials file; say nothing.
      setCopied(false);
    }
  }

  if (setup.isLoading) return <PageLoader />;

  if (setup.isError || !setup.data) {
    return (
      <div className="min-h-dvh bg-background flex flex-col">
        <header className="app-header">
          <div className="container app-nav">
            <div className="app-nav-brand">
              <Wordmark />
            </div>
          </div>
        </header>
        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="text-center space-y-3" data-testid="setup-check-failed">
            <p className="text-sm text-destructive">{t("setup.checkFailed")}</p>
            <Button type="button" size="sm" onClick={() => void setup.refetch()}>
              {t("setup.retry")}
            </Button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-background flex flex-col">
      <header className="app-header">
        <div className="container app-nav">
          <div className="app-nav-brand">
            <Wordmark />
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-lg animate-fade-in-up" data-testid="setup-page">
          <p className="kicker kicker-accent mb-3">{t("setup.kicker")}</p>
          <h1 className="page-title">{t("setup.title")}</h1>
          <p className="text-sm text-muted-foreground mt-2">{t("setup.subtitle")}</p>

          <hr className="rule my-8" />

          {credentials ? (
            <section
              className="rounded-lg border border-border bg-card/60 p-5 space-y-3"
              data-testid="setup-credentials"
            >
              <h2 className="font-display text-base font-semibold text-foreground">
                {t("setup.credentialsTitle")}
              </h2>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t("setup.credentialsNote")}
              </p>
              <dl className="space-y-2 text-sm">
                <div className="flex items-baseline gap-3">
                  <dt className="kicker shrink-0">{t("setup.usernameLabel")}</dt>
                  <dd className="font-mono" data-testid="setup-username">
                    {credentials.username}
                  </dd>
                </div>
                <div className="flex items-baseline gap-3">
                  <dt className="kicker shrink-0">{t("setup.passwordLabel")}</dt>
                  <dd className="font-mono break-all" data-testid="setup-password">
                    {credentials.password}
                  </dd>
                </div>
              </dl>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" size="sm" variant="outline" onClick={() => void copyPassword()}>
                  {copied ? t("setup.copied") : t("setup.copyPassword")}
                </Button>
                <Button type="button" size="sm" onClick={() => navigate("/login")}>
                  {t("setup.goSignIn")}
                </Button>
              </div>
              {credentials.credentialsPath && (
                <p className="text-xs text-muted-foreground">
                  {t("setup.credentialsFile", { path: credentials.credentialsPath })}
                </p>
              )}
            </section>
          ) : showRestore ? (
            <section className="space-y-4">
              <button
                type="button"
                className="app-nav-back -ml-1 gap-1 text-sm"
                onClick={() => setShowRestore(false)}
              >
                <ArrowLeft className="w-4 h-4" />
                <span>{t("common.back")}</span>
              </button>
              <RestoreBackupPanel />
            </section>
          ) : (
            <div className="space-y-4">
              <section className="rounded-lg border border-border bg-card/60 p-5">
                <h2 className="font-display text-base font-semibold text-foreground">
                  {t("setup.newTitle")}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground leading-relaxed">
                  {setup.data.firstRunAccount === "register"
                    ? t("setup.registerDescription")
                    : t("setup.newDescription")}
                </p>
                <Button
                  type="button"
                  size="sm"
                  className="mt-4"
                  disabled={busy}
                  onClick={() => void createAccount()}
                  data-testid="setup-new"
                >
                  {busy
                    ? t("setup.creating")
                    : setup.data.firstRunAccount === "register"
                      ? t("setup.registerAction")
                      : t("setup.newAction")}
                </Button>
              </section>

              <section className="rounded-lg border border-border bg-card/60 p-5">
                <h2 className="font-display text-base font-semibold text-foreground">
                  {t("setup.restoreTitle")}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground leading-relaxed">
                  {t("setup.restoreDescription")}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-4"
                  onClick={() => setShowRestore(true)}
                  data-testid="setup-restore"
                >
                  {t("setup.restoreAction")}
                </Button>
              </section>

              {error && (
                <p className="text-sm text-destructive" role="alert" data-testid="setup-error">
                  {error}
                </p>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
