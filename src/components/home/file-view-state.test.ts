import { expect, it, vi } from "vitest";
import { fileViewPreferences } from "./file-view-state";
it("keeps the file tree usable when preferences cannot be accessed or saved", () => {
  vi.stubGlobal("localStorage", {
    getItem() { throw new DOMException("Unavailable","SecurityError"); },
    setItem() { throw new DOMException("Full","QuotaExceededError"); },
  });
  try {
    expect(fileViewPreferences.read("readonly").tree).toBe(true);
    fileViewPreferences.write("readonly",{tree:false,expanded:["notes"]});
    expect(fileViewPreferences.read("readonly")).toEqual({tree:false,expanded:["notes"]});
    expect(fileViewPreferences.read("another").expanded).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});
