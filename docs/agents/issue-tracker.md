# Issue Tracker: Local Markdown

Engineering work for this repository — specs, implementation tickets, and wayfinding maps — lives as markdown files under `.scratch/`, which `.gitignore` already excludes from version control. GitHub Issues is not a work tracker here: it is the inbound channel for reports from people using the plugin, and no agent publishes tickets, slices, or specs there.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation tickets are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- Triage state is a `Status:` line near the top of each ticket file, using the role strings in `triage-labels.md`
- Comments and conversation history append to the bottom of the file under a `## Comments` heading
- Blocking is a `Blocked by: NN, NN` line near the top; a ticket is unblocked once every file it lists is `Status: resolved`

## When a skill says "publish to the issue tracker"

Create a file under `.scratch/<feature-slug>/issues/`, creating the directory if needed. No agent runs `gh issue create` for engineering work.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the ticket number directly.

## Triage Surface

- **Local files are the triage queue.** The canonical roles apply to `.scratch/**/issues/*.md` exactly as tracker issues.
- **GitHub Issues is inbound only.** Plugin users report bugs and feature requests through `.github/ISSUE_TEMPLATE/`; read them with `gh issue view` / `gh issue list`, answer and close them on GitHub, and when the work is ours to do, record it as a local ticket under `.scratch/`. An external report is never re-filed as an engineering ticket on GitHub.
- **PRs as a request surface: no.** External pull requests implement existing work; they are not a triage input.
- **Already implemented**: answer with the code location, then close the report on GitHub. Do not keep it open, and do not delete it.

## Wayfinding Operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `.scratch/<effort>/map.md`, holding Destination, Notes, Decisions so far, Not yet specified, and Out of scope.
- **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `resolved`.
- **Frontier**: scan `.scratch/<effort>/issues/` for files that are open, unblocked, and unclaimed; first by number wins.
- **Claim**: set `Status: claimed` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
