import "server-only";
import { getStory, hasErrors, listStories, normalizeUrl, plantInputs, type StoryTag } from "../../src/world/stories/library";
import { getStories, HttpError, plantStories, removeStory } from "./runs";
import type { StoryRow } from "./types";

export type { Article, Issue, Story, StoryTag } from "../../src/world/stories/library";
export { libraryDir } from "../../src/world/stories/library";

export const getLibrary = () => listStories();

const tagOf = (row: StoryRow): StoryTag | undefined => (row.metadata?.story?.slug ? row.metadata.story : undefined);

/**
 * Plant every article of a library story into a run. Planting a story again replaces its pages and removes the
 * ones whose article was deleted from disk (or whose URL changed), so the run matches the library.
 */
export async function plantLibraryStory(runId: string, slug: string): Promise<StoryRow[]> {
  const story = getStory(slug);
  if (!story) throw new HttpError(404, `No story "${slug}" in the library`);
  if (hasErrors(story)) {
    const first = story.issues.find((i) => i.level === "error")!;
    throw new HttpError(400, `"${story.title}" has errors; fix them first (${first.file ? `${first.file}: ` : ""}${first.message})`);
  }
  const inputs = plantInputs(story);
  const keep = new Set(inputs.map((i) => normalizeUrl(i.url)));
  const view = await getStories(runId);
  const stale = view.external.filter((r) => tagOf(r)?.slug === slug && !keep.has(normalizeUrl(r.url)));
  const planted = await plantStories(runId, inputs);
  for (const r of stale) await removeStory(runId, r.url);
  return planted;
}

/** Remove every page planted from a story. */
export async function unplantStory(runId: string, slug: string): Promise<number> {
  const view = await getStories(runId);
  const rows = view.external.filter((r) => tagOf(r)?.slug === slug);
  if (!rows.length) throw new HttpError(404, `No articles from "${slug}" are planted in this run`);
  for (const r of rows) await removeStory(runId, r.url);
  return rows.length;
}
