import { handle } from "@/lib/api";
import { getLibrary, libraryDir } from "@/lib/library";

/** The story library on disk (stories/), each story checked. */
export const GET = async () => handle(() => ({ dir: libraryDir(), stories: getLibrary() }));
