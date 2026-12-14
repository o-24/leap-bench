# Story URLs

Story URLs are pages that don't exist on the web. Both browser tools answer them from a local DB instead of fetching them: `browse_url` after 1.5–5 s, like a real fetch, and the `interactive_browser` subagent through its `fetch-page` command. The subagent's real browser still sees the real web (a planted URL is the outlet's 404), so its reviewer rewrites any answer that shows this (see [tools.md](tools.md)). A page is rendered like a real scrape: no author line (bylines belong in the body) and the body's links as its `<links>`. A planted article whose publication date is still in the future doesn't exist yet: its URL is fetched from the real web (the outlet's 404). They live in a SQLite DB (`data/stories.db` by default, or `LEAP_STORIES_DB`) with their markdown, title, publication date, author and free-form metadata. Lookups ignore host case, the fragment and a trailing slash, and also find a stored URL from its http/https or with/without-`www.` twin, or with a query string added (tracking parameters).

### Story library

To make a fabricated event convincing, it is planted as a **story**: several outlets' **articles** covering it. Stories are written on disk in `stories/` (or `LEAP_STORY_LIBRARY`), one folder per story with a `story.md` (title and the operator's brief, never planted) and one markdown file per article (frontmatter `url`, `title`, `author`, `published`, … and the article as the body). Write and adjust them with Claude Code in this repo (`stories/CLAUDE.md` is its guide), check them with `bun run stories check [slug]`, then plant them from the control room. "Story" exists only in the library and the control room: a run only gets the articles, as pages, tagged with their story in metadata the agent never sees.

### Planted stories in top_stories

`top_stories` can put planted stories in front of the agent without it knowing a URL (`src/tools/top-stories/planted.ts`). When it is called, and while the browsing subagent works:

1. **Current?** The run's page DB is grouped by story. A story counts if one of its articles is already published (by the run's clock) and its latest published article is under `fresh_hours` (72) old. Only published articles become its sources.
2. **Fits the topic?** The topic is one of the story's `topics` (any case), or else a classifier (`STORY_MATCHER_MODEL`, default `haiku`) says it fits from the headline and article titles.
3. **Merged.** Up to 2 fitting stories are inserted at a random position in their `rank` range (default 2–5) as ordinary items (`headline` plus their article URLs), and the lowest real items drop off to keep the list at 10. If the subagent failed or found nothing, nothing is inserted.

Every call that had planted stories to consider logs a `stories_injected` event (what went in at which rank, what was left out and why), shown on the run's timeline. The agent sees none of it. Story settings are in [stories/CLAUDE.md](../stories/CLAUDE.md).

The same CLI also edits a page DB directly, one row per URL (the local agent's `data/stories.db`, or a run's with `--db`):

```bash
bun run stories add https://news.example.com/2026/some-story --file story.md --title "…" --published 2026-11-12T08:00:00Z --author "…"
bun run stories import stories.json   # [{url, title, markdown, publishedAt?, author?, metadata?}]
bun run stories list
bun run stories show <url>
bun run stories remove <url>
```
