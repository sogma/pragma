// Whether the disk takes two names that differ only by case for one entry, as
// macOS and Windows do. A test whose folder holds both names can't run there.
export const foldsCase = process.platform === "darwin" || process.platform === "win32";
