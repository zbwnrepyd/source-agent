// AIHOT's uses.ts read `participation_mode` and the module `uses` list to decide whether a source is read
// whole. This collector always extracts the article body inline, so it reads whole regardless.
export const readsWhole = (_s: { participation_mode?: string; uses?: readonly string[] }): boolean => true;
