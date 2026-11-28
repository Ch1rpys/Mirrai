/**
 * The first-run page's one write route (C8.3).
 *
 * An empty instance now asks "new or restore" before anybody creates an
 * account. This is the "new" half: it creates the same local administrator
 * the boot used to create, and returns the generated password once so the
 * page can show it. The restore half is `server/backup/route.ts`, and it
 * still only accepts an empty instance — so the two can never both win.
 *
 * Security notes, because this route creates the account the whole app
 * trusts:
 *
 *  - it only works while the database has no users at all;
 *  - it is rate limited by IP (there is no account to key a limit by yet);
 *  - it is off in `MIRRAI_BOOTSTRAP_ADMIN=manual`, where the operator
 *    registers with their own username and password instead;
 *  - the generated password is returned once, with `Cache-Control:
 *    no-store`, and is written to a file only the owner can read;
 *  - it is behind the `/api` CSRF guard, like every other mutating route.
 */
import type { Express, Request, Response } from "express";
import { copy } from "@shared/copy";
import { readLocale } from "../_core/context";
import { ENV } from "../_core/env";
import { getClientIp, RATE_LIMITS, rateLimiter } from "../_core/rate-limit";
import { instanceIsEmptyForRoute } from "../backup/service";
import { createFirstAdminAccount } from "./bootstrap";

export function registerSetupRoutes(app: Express): void {
  /**
   * Creates the first administrator on an otherwise empty instance.
   *
   * The body is empty; there is nothing to choose but "the local admin".
   * The page shows the password once and then sends the operator to the
   * sign-in form, where it is used like any other password.
   */
  app.post("/api/setup/create-admin", async (req: Request, res: Response) => {
    const locale = readLocale(req);
    const limit = await rateLimiter.check(getClientIp(req), RATE_LIMITS.firstRunAdmin);
    if (!limit.allowed) {
      res.status(429).json({ error: copy(locale, "errors.rateLimited") });
      return;
    }
    if (ENV.bootstrapAdmin === "manual") {
      res.status(403).json({ error: copy(locale, "setup.errorManual") });
      return;
    }

    try {
      if (!(await instanceIsEmptyForRoute())) {
        res.status(409).json({ error: copy(locale, "setup.errorAlreadySetUp") });
        return;
      }
    } catch {
      res.status(503).json({ error: copy(locale, "setup.errorFailed") });
      return;
    }

    const created = await createFirstAdminAccount();
    if (!created.created || !created.username || !created.password) {
      /**
       * Two tabs can both see the empty instance and both call this. The
       * second one loses to the unique index inside `createUser`; the
       * useful answer then is "somebody already set this up", not "the
       * server is broken". A real failure keeps the same sentence as the
       * database being unreachable: try again, or register by hand.
       */
      try {
        if (!(await instanceIsEmptyForRoute())) {
          res.status(409).json({ error: copy(locale, "setup.errorAlreadySetUp") });
          return;
        }
      } catch {
        // Fall through to the failure sentence.
      }
      res.status(500).json({ error: copy(locale, "setup.errorFailed") });
      return;
    }

    // The password is in this response: no cache, no intermediate copy.
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      message: copy(locale, "setup.created"),
      username: created.username,
      password: created.password,
      credentialsPath: created.credentialsPath ?? null,
    });
  });
}
