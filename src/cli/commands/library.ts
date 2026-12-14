import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { knownLibraryFolders, listLibraryFolder, unlistLibraryFolder } from "../../server/libraryFolders.ts";

// The list of folders every space's Add library menu offers, typed here
// because a host with no desktop app has no folder picker, and no route may
// take a folder (docs/architecture.md's Document writes and reference
// integrity). A space adds one from the menu; nothing here touches a space.
export function registerLibraryCommand(program: Command): void {
  const library = program
    .command("library")
    .description("Keep the folders any space can add as a library from its Libraries panel");

  library
    .command("add <folder>")
    .description("Offer a folder to every space's Add library menu")
    .option("--label <name>", "the name the menu shows (default: the folder's name)")
    .action((folder: string, options: { label?: string }) => {
      const target = path.resolve(folder);
      if (!isDirectory(target)) {
        refuse(`${target} is not a directory.`);
        return;
      }

      const label = options.label?.trim() || path.basename(target) || target;
      const { folder: listed, added } = listLibraryFolder(target, label);
      if (!added) {
        console.log(`${target} is already offered, as ${listed.label}.`);
        return;
      }
      console.log(`Added ${target} as ${listed.label}. Any space can add it from the + in its Libraries panel.`);
    });

  library
    .command("list")
    .description("List the folders the Add library menu offers, with the spaces that use each")
    .action(() => {
      const rows = knownLibraryFolders().map((known) => ({
        label: known.label,
        folder: `${known.path}${existsSync(known.path) ? "" : "  (folder not found)"}`,
        spaces: known.spaces.length > 0 ? known.spaces.join(", ") : "none yet",
      }));
      if (rows.length === 0) {
        console.log("No library folders yet. Add one with pragma library add <folder>.");
        return;
      }

      const labelWidth = Math.max("LABEL".length, ...rows.map((row) => row.label.length));
      const folderWidth = Math.max("FOLDER".length, ...rows.map((row) => row.folder.length));
      console.log(`${"LABEL".padEnd(labelWidth)}  ${"FOLDER".padEnd(folderWidth)}  USED BY`);
      for (const row of rows) {
        console.log(`${row.label.padEnd(labelWidth)}  ${row.folder.padEnd(folderWidth)}  ${row.spaces}`);
      }
    });

  library
    .command("remove <folder>")
    .description("Stop offering a folder you added; spaces that use it keep it")
    .action((folder: string) => {
      const target = path.resolve(folder);
      const removed = unlistLibraryFolder(target);
      // A space's own library stays on offer to the others while it has it.
      const spaces = knownLibraryFolders().find((known) => known.path === target)?.spaces ?? [];
      const using = `${spaces.join(", ")} ${spaces.length === 1 ? "uses" : "use"} it`;
      if (removed === undefined) {
        refuse(
          spaces.length > 0
            ? `${target} wasn't added with pragma library add. The Add library menu offers it because ${using}.`
            : `${target} isn't offered. Run pragma library list to see the folders that are.`,
        );
        return;
      }
      console.log(
        spaces.length > 0
          ? `Removed ${target}. The Add library menu still offers it, because ${using}.`
          : `Removed ${target}. No space's Add library menu offers it now.`,
      );
    });
}

function isDirectory(target: string): boolean {
  return existsSync(target) && statSync(target).isDirectory();
}

function refuse(message: string): void {
  console.error(message);
  process.exitCode = 1;
}
