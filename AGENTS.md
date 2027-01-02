# Working on fuelr

Develop directly on `main`. Leave changes unstaged for the maintainer to review, commit, and push. When editing a staged file, preserve the staged version.

Make placeholders unmistakable in configuration and examples. Use a descriptive token such as `<PUBLIC_HTTPS_URL>` and explain what replaces it.

When adding or upgrading a dependency, check its official registry or release notes and use the latest stable version. Use an explicit version so major upgrades are deliberate.

Treat fuelr’s local development data as disposable. Edit existing tables in their original migrations and recreate the local development database. New tables can have their own migrations. When replacing a local setup, remove obsolete data and unused project resources. Keep backups only when explicitly requested.

Use the [user stories and review scenarios](docs/user-stories.md) as the source of truth for how fuelr should work. Slack is the only user interface. The browser is for sign-in only. Find the relevant examples in the [scenario index](docs/user-stories.md#review-index). The scenarios take precedence over earlier designs, review drafts, and existing behaviour when deciding what to build.

Always design fuelr from first principles. Start with the user’s goal, the required behaviour, and the real constraints. Compare viable options against the same criteria and choose the simplest design that meets all the requirements. Revisit earlier decisions when requirements change, even if the best solution requires substantial rework. Explain the trade-offs behind consequential choices.

Before coding, identify the outcome to verify. For each decision, ask where it belongs and which parts of fuelr need to know about it. Keep test setup, deployment settings, and display choices out of shared data models.

Group related files in `src/` by responsibility. Introduce directories when the work needs them, such as `feedr/` for the real Feedr client and `lunch/` when planning grows beyond `lunch-plan.ts`.

Prefer clarity over brevity when naming variables, functions, and callbacks, including in tests. Name what a value represents (`appHomeOpenedPayload`) or what a function does (`getHomeViewForUser`). Avoid trailing prepositions such as `For`, `With`, or `By`. Name the subject and expected behaviour in each test title.

Read each changed name, comment, and test title in isolation. If a reader could ask “switching what?” or “saving what?”, name the object explicitly (`isSwitchingFeedrAccounts`, `savingFeedrConnection`). A test title should make sense in a failure report without the file name or setup.

Write replies, documentation, app messages, comments, and test titles in plain language. Say who does what and what happens as a result. When timing matters, spell out which events happen together or in sequence. For example, “If the user disconnects Feedr while fuelr is renewing their sign-in session, the account stays disconnected.” When explaining a safeguard, describe the situation that triggers it and the problem it prevents.

Check configuration, API payloads, and test fixtures against the types owned by the code or SDK that consumes them. Use `satisfies` for object literals when inference alone would let a mistake through. Validate external input at runtime. During review, ask whether a missing field, a misspelled key, or an invalid value would be caught, and avoid casts that hide these errors.

Before asking for review, reread the whole change, including new files. What would break if you removed each new field, branch, or abstraction? Would the tests catch a realistic failure and still pass if the implementation changed but the behaviour stayed the same? Simplify the code and fix gaps you find before handing it back.

Run `npm run check` with the Node.js version in `.nvmrc` after the final edit, including documentation-only edits. If anything changes afterwards, rerun it. Report any checks that failed or could not run.

Consult `CLAUDE.md` for local workflow and engineering conventions when present. Use the [implementation plan](docs/implementation-plan.md) for the PR sequence and verification steps. Keep each PR focused on one outcome a reviewer can verify independently.

Cover every behaviour fuelr controls with automated tests. For each expected result in a live check, identify the assertion that would fail if fuelr got it wrong. Several focused tests can cover one journey. Use live checks to verify assumptions about Slack, Feedr, and the devices running them.

For every step, compare the full change with the relevant user stories. Give the maintainer a live check for every new or changed behaviour that can be tested on the running system, even if automated tests already cover it. Include alternative paths, boundary cases, conflicting actions, failures, and recovery where relevant. Make each check trigger the behaviour it claims to test. Combine checks when one journey proves several outcomes.

Use the normal Slack and Feedr flows. The maintainer can test on a Mac and iPhone, place real orders using employer credit, and cancel them afterwards. Do not add test-only code, temporary scripts, or purchase blockers for live checks.

For each check, give the starting conditions, exact actions, expected results, what should stay unchanged, and how to undo temporary changes. Put every check beside the action that makes it possible, before asking the maintainer to move on or change the setup. Use current dates, dishes, and prices when available. Say what to verify in Slack and on Feedr for each affected date. Distinguish what passed live, what remains for the maintainer to try, and what was only simulated. For anything a live check cannot prove, explain why, what evidence covers it, and any remaining gap.

Use the Oxford comma in replies, documentation, and other user-facing text.

Describe a generic user in the third person. Write “the user sees” when describing an outcome. Use “you” when speaking directly to the reader, including in fuelr’s messages. Avoid “I” and “we” in fuelr’s own voice.
