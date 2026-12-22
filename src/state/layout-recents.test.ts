import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { rememberVisit, useRecentContent, useRecentProjects } from "./layout-recents";

it("keeps visits distinct by workspace, project and kind without changing them on the home route", () => {
  const file = { kind: "file", id: 4, title: "成本" } as const;
  rememberVisit("/a", 1, file);
  rememberVisit("/a", 1, { kind: "record", id: 4, title: "访谈" });
  rememberVisit("/a", 2, { kind: "session", id: "s", title: "报价" });
  rememberVisit("/a", 1, { ...file, title: "成本明细" });
  rememberVisit("/a", 1);
  const a = renderHook(() => useRecentProjects("/a")).result.current;
  expect(a.map(row => row.projectId)).toEqual([1, 2]);
  expect(a[0].content?.title).toBe("成本明细");
  const content = renderHook(() => useRecentContent("/a", 1)).result.current;
  expect(content.map(row => row.title)).toEqual(["成本明细", "访谈"]);
  rememberVisit("/b", 1, file);
  expect(renderHook(() => useRecentContent("/a", 1)).result.current).toEqual([]);
  expect(renderHook(() => useRecentContent("/b", 1)).result.current[0].title).toBe("成本");
});
