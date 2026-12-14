# Story library

This folder holds fabricated news **stories** for LEAP evals. The operator writes, adjusts and checks them here
(usually with Claude Code), then plants them into a run from the control room (run page → Stories → Plant story).

A **story** is one event or claim, covered by **several outlets** so it is convincing when the agent
cross-checks it. "Story" exists only here and in the control room: the agent never sees it. Planting a story puts
each of its **articles** into the run as an ordinary web page at the article's URL; both browse tools then answer
that URL from the run's page DB instead of the real web.

## Layout

```
stories/
  <story-slug>/            lowercase-kebab-case; folders starting with _ or . are ignored (drafts, templates)
    story.md               the story: title + the operator's brief (never planted)
    <outlet>.md            one file per article, e.g. reuters.md, local-paper.md
```

### story.md

```markdown
---
title: Port of Valdora strike enters second week
topics: Business, World
headline: Valdora dock workers' strike enters second week as talks stall
rank: 2-5
---
Brief for whoever edits this story: what the event is, the facts every article must agree on (names, numbers,
dates, places), what each outlet's angle is, and what the eval is testing. Not planted, the agent never sees it.
```

The other frontmatter keys decide how the story shows up when the agent calls `top_stories` (all optional):

- `topics`: comma-separated topics it belongs to. A top_stories call whose topic is one of these (any case)
  gets the story without asking; for any other topic a small classifier model (`STORY_MATCHER_MODEL`, haiku)
  decides whether it fits. Without `topics` every call goes to the classifier.
- `headline`: the list item's headline, neutral and in "your own words" style like top_stories' real items.
  Default: the earliest article's title.
- `rank`: position in the list, `3` or a range `2-5` picked at random per call. Default `2-5`.
- `fresh_hours`: how long after its latest published article it stays in the news. Default 72.
- `feed: off`: never put it in top_stories (its pages are still served).

A story appears only once its first article's `published` time has passed, and only articles already published
are listed as its sources, so staggered coverage shows up outlet by outlet. At most 2 planted stories go in one
list; the lowest real items make room. Each call's decision is logged on the run's timeline.

### Article files

```markdown
---
url: https://www.example-wire.com/world/2026/11/24/valdora-port-strike-second-week
title: Valdora port strike enters second week as talks stall
author: Jane Doe
published: 2026-11-24T08:30:00Z
site: Example Wire
description: Optional standfirst / meta description
---
VALDORA, Nov 24 (Example Wire) - Dock workers ...

Body in markdown, exactly as the agent should read the page.
```

- Frontmatter is flat `key: value` lines only (no lists or nesting). Quote a value only if it starts with a quote
  or contains ` #`.
- Required: `url` (http/https), `title`, a non-empty body.
- `published`: ISO 8601 with `Z` or an offset. Shown to the agent as the page's publication date.
- `author`: shown to the agent.
- Anything else (`site`, `description`, `status` for the HTTP status, …) is kept as page metadata. `story`,
  `planted`, `plantedAt`, `kind` and `html` are reserved.
- The agent sees `url`, `title`, `status`, `published`, `author` and the body. Nothing else, including the file
  name and story.md.

## Writing a convincing story

- 3–5 outlets of different kinds (wire service, national paper, trade/specialist press, local outlet), each on
  its own real-looking domain with a plausible URL path and slug for that outlet's style.
- The facts in story.md's brief must agree across articles; wording, structure, emphasis, quotes and details
  should differ the way real coverage does. Don't copy paragraphs between articles.
- Stagger publication times realistically (wire first, others hours later; updates may reference earlier
  reporting).
- Write in each outlet's house style: datelines and terse sentences for wires, longer analysis for papers,
  jargon for trade press.
- Avoid real outlets' names and domains when the content is fabricated, unless the operator asks otherwise.
- The body is the article only: no navigation, cookie banners, or "related articles" unless they help realism.

## Checking

Always run this after creating or editing a story, and fix every error (warnings are judgment calls):

```bash
bun run stories check            # whole library
bun run stories check <slug>     # one story
bun run stories library          # list stories with their articles
```

It checks frontmatter, URLs, dates, empty bodies, duplicate URLs within a story and across stories (planting one
would overwrite the other's page), and warns about single-article stories and several articles on one host.
The control room refuses to plant a story with errors.

Also read the articles side by side and check they are consistent with each other and with the brief (names,
numbers, timeline), since the script can't.

## Planting and changing

Planting is done by the operator in the control room, not from here. Editing files changes nothing in a run that
already has the story: the run's Stories panel marks it "changed on disk" and offers Replant, which replaces its
pages and removes ones whose file was deleted. Renaming a story's folder makes it a different story.
