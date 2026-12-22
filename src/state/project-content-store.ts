import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  contentLayoutKey, contentLayoutWorkspaceId, emptyContentLayout, sanitizeContentLayouts, sanitizeContentView,
  type ContentObject, type ContentPane, type ContentScope, type ContentView, type ProjectContentLayout,
} from "../lib/project-content-layout";

type PaneId = ContentPane["id"];
export interface ProjectContentState {
  layouts: Record<string, ProjectContentLayout>;
  open: (scope: ContentScope, object: ContentObject, options?: { paneId?: PaneId; view?: ContentView }) => string;
  select: (scope: ContentScope, paneId: PaneId, tabId: string) => void;
  selectHome: (scope: ContentScope) => void;
  focus: (scope: ContentScope, paneId: PaneId) => void;
  splitRemembered: (scope: ContentScope) => void;
  split: (scope: ContentScope) => void;
  move: (scope: ContentScope, tabId: string, paneId: PaneId, index?: number) => void;
  reorder: (scope: ContentScope, paneId: PaneId, tabId: string, index: number) => void;
  reorderTabs: (scope: ContentScope, tabId: string, index: number) => void;
  swapPanes: (scope: ContentScope) => void;
  showInPane: (scope: ContentScope, paneId: PaneId, tabId: string) => void;
  showSingle: (scope: ContentScope, paneId: PaneId) => void;
  merge: (scope: ContentScope) => void;
  close: (scope: ContentScope, tabId: string) => void;
  setRatio: (scope: ContentScope, ratio: number) => void;
  updateView: (scope: ContentScope, tabId: string, partialView: ContentView) => void;
  updateTitle: (scope: ContentScope, tabId: string, title: string) => void;
  clearWorkspace: (workspaceId: string) => void;
}

function removeFromPane(pane: ContentPane, tabId: string) {
  const index = pane.tabIds.indexOf(tabId);
  pane.tabIds.splice(index, 1);
  if (pane.selectedTabId === tabId) pane.selectedTabId = pane.tabIds[index] ?? pane.tabIds[index - 1] ?? null;
}

function mergePanes(layout: ProjectContentLayout) {
  const focused = layout.panes.find(pane => pane.id === layout.focusedPaneId)!;
  const tabIds = layout.panes.flatMap(pane => pane.tabIds);
  const selectedTabId = focused.id === "left" ? focused.selectedTabId
    : focused.selectedTabId ?? layout.panes[0].selectedTabId;
  layout.panes = [{ id: "left", tabIds, selectedTabId }];
  layout.focusedPaneId = "left";
}

function swapPaneContents(layout: ProjectContentLayout) {
  const [left, right] = layout.panes;
  if (left.selectedTabId === null) {
    const tabId = right.selectedTabId;
    if (tabId !== null) {
      removeFromPane(right, tabId);
      left.tabIds.push(tabId);
      left.tabIds = layout.tabs.filter(tab => left.tabIds.includes(tab.id)).map(tab => tab.id);
      left.selectedTabId = tabId;
    }
  } else layout.panes = [{ ...right, id: "left" }, { ...left, id: "right" }];
}

function insertIndex(index: number | undefined, length: number) {
  return index === undefined || !Number.isFinite(index) ? length : Math.max(0, Math.min(length, Math.trunc(index)));
}

export const useProjectContentStore = create<ProjectContentState>()(persist((set) => {
  function edit(scope: ContentScope, change: (layout: ProjectContentLayout) => void) {
    set(state => {
      const key = contentLayoutKey(scope);
      const previous = state.layouts[key] ?? emptyContentLayout();
      const layout = {
        ...previous, tabs: [...previous.tabs],
        panes: previous.panes.map(pane => ({ ...pane, tabIds: [...pane.tabIds] })),
      };
      change(layout);
      return { layouts: { ...state.layouts, [key]: layout } };
    });
  }
  return {
    layouts: {},
    // Authority is checked by the service before entering this synchronous boundary.
    open: (scope, object, options) => {
      const view = options?.view === undefined ? undefined : sanitizeContentView(options.view);
      if (view === null) throw new Error("Invalid project content view");
      const presentation: ContentObject = { kind: object.kind, id: object.id, title: object.title };
      if (object.kind === "record" && typeof object.isVoice === "boolean") presentation.isVoice = object.isVoice;
      let tabId = "";
      set(state => {
        const key = contentLayoutKey(scope);
        const previous = state.layouts[key] ?? emptyContentLayout();
        const existing = previous.tabs.find(tab => tab.object.kind === object.kind && tab.object.id === object.id);
        tabId = existing?.id ?? crypto.randomUUID();
        const pane = existing
          ? previous.panes.find(candidate => candidate.tabIds.includes(tabId))!
          : previous.panes.find(candidate => candidate.id === (options?.paneId ?? previous.focusedPaneId)) ?? previous.panes[0];
        const tabs = existing
          ? previous.tabs.map(tab => tab.id === tabId ? { ...tab, object: { ...tab.object, ...presentation }, view: view ? { ...tab.view, ...view } : tab.view } : tab)
          : [...previous.tabs, { id: tabId, object: presentation, view: { ...view } }];
        return { layouts: { ...state.layouts, [key]: {
          ...previous, tabs, focusedPaneId: pane.id,
          panes: previous.panes.map(candidate => candidate.id === pane.id
            ? { ...candidate, tabIds: existing ? candidate.tabIds : [...candidate.tabIds, tabId], selectedTabId: tabId }
            : candidate),
        } } };
      });
      return tabId;
    },
    select: (scope, paneId, tabId) => edit(scope, layout => {
      const pane = layout.panes.find(candidate => candidate.id === paneId);
      if (!pane?.tabIds.includes(tabId)) return;
      pane.selectedTabId = tabId;
      layout.focusedPaneId = paneId;
    }),
    selectHome: scope => edit(scope, layout => {
      layout.panes[0].selectedTabId = null;
      layout.focusedPaneId = "left";
    }),
    focus: (scope, paneId) => edit(scope, layout => {
      if (layout.panes.some(pane => pane.id === paneId)) layout.focusedPaneId = paneId;
    }),
    splitRemembered: scope => edit(scope, layout => {
      if (layout.panes.length === 2) return;
      const current = layout.panes[0].selectedTabId;
      const saved = layout.rememberedSplit;
      delete layout.rememberedSplit;
      const rightIds = layout.tabs.filter(tab => saved?.rightTabIds.includes(tab.id)).map(tab => tab.id);
      if (!saved || rightIds.length === 0) {
        const left = layout.panes[0];
        if (current !== null) removeFromPane(left, current);
        layout.panes.push({ id: "right", tabIds: current === null ? [] : [current], selectedTabId: current });
        layout.focusedPaneId = "right";
        return;
      }
      const leftIds = layout.tabs.filter(tab => !rightIds.includes(tab.id)).map(tab => tab.id);
      const inRight = current !== null && rightIds.includes(current);
      const leftSelected = inRight ? saved.leftSelectedTabId : current;
      const rightSelected = inRight ? current : saved.rightSelectedTabId && rightIds.includes(saved.rightSelectedTabId) ? saved.rightSelectedTabId : rightIds[0];
      layout.panes = [{ id: "left", tabIds: leftIds, selectedTabId: leftSelected }, { id: "right", tabIds: rightIds, selectedTabId: rightSelected }];
      layout.focusedPaneId = inRight ? "right" : "left";
    }),
    split: scope => edit(scope, layout => {
      if (layout.panes.length === 2) return;
      const left = layout.panes[0];
      const tabId = left.selectedTabId;
      if (tabId !== null) removeFromPane(left, tabId);
      layout.panes.push({ id: "right", tabIds: tabId === null ? [] : [tabId], selectedTabId: tabId });
      layout.focusedPaneId = "right";
    }),
    move: (scope, tabId, paneId, index) => edit(scope, layout => {
      const source = layout.panes.find(pane => pane.tabIds.includes(tabId));
      const target = layout.panes.find(pane => pane.id === paneId);
      if (!source || !target) return;
      removeFromPane(source, tabId);
      target.tabIds.splice(insertIndex(index, target.tabIds.length), 0, tabId);
      target.selectedTabId = tabId;
      layout.focusedPaneId = paneId;
    }),
    reorder: (scope, paneId, tabId, index) => edit(scope, layout => {
      const pane = layout.panes.find(candidate => candidate.id === paneId);
      if (!pane?.tabIds.includes(tabId)) return;
      pane.tabIds.splice(pane.tabIds.indexOf(tabId), 1);
      pane.tabIds.splice(insertIndex(index, pane.tabIds.length), 0, tabId);
    }),
    reorderTabs: (scope, tabId, index) => edit(scope, layout => {
      const from = layout.tabs.findIndex(tab => tab.id === tabId);
      if (from < 0) return;
      const [tab] = layout.tabs.splice(from, 1);
      layout.tabs.splice(insertIndex(index, layout.tabs.length), 0, tab);
      for (const pane of layout.panes) pane.tabIds = layout.tabs.filter(item => pane.tabIds.includes(item.id)).map(item => item.id);
    }),
    swapPanes: scope => edit(scope, layout => {
      if (layout.panes.length !== 2) return;
      swapPaneContents(layout);
      layout.focusedPaneId = layout.focusedPaneId === "left" ? "right" : "left";
    }),
    showInPane: (scope, paneId, tabId) => edit(scope, layout => {
      const target = layout.panes.find(pane => pane.id === paneId);
      const source = layout.panes.find(pane => pane.tabIds.includes(tabId));
      if (!target || !source) return;
      if (source !== target) {
        // A local picker can exchange the two visible pages. Background tabs stay put.
        const exchange = source.selectedTabId === tabId ? target.selectedTabId : null;
        removeFromPane(source, tabId);
        if (exchange) {
          removeFromPane(target, exchange);
          source.tabIds.push(exchange);
          source.selectedTabId = exchange;
        }
        target.tabIds.push(tabId);
        for (const pane of layout.panes) pane.tabIds = layout.tabs.filter(tab => pane.tabIds.includes(tab.id)).map(tab => tab.id);
      }
      target.selectedTabId = tabId;
      layout.focusedPaneId = paneId;
    }),
    showSingle: (scope, paneId) => edit(scope, layout => {
      const pane = layout.panes.find(item => item.id === paneId);
      if (!pane) return;
      if (layout.panes.length === 2) layout.rememberedSplit = {
        rightTabIds: [...layout.panes[1].tabIds],
        leftSelectedTabId: layout.panes[0].selectedTabId,
        rightSelectedTabId: layout.panes[1].selectedTabId,
      };
      const selectedTabId = pane.id === "right" && pane.selectedTabId === null
        ? layout.panes[0].selectedTabId : pane.selectedTabId;
      layout.panes = [{ id: "left", tabIds: layout.tabs.map(tab => tab.id), selectedTabId }];
      layout.focusedPaneId = "left";
    }),
    merge: scope => edit(scope, mergePanes),
    close: (scope, tabId) => edit(scope, layout => {
      const pane = layout.panes.find(candidate => candidate.tabIds.includes(tabId));
      if (!pane) return;
      removeFromPane(pane, tabId);
      layout.tabs = layout.tabs.filter(tab => tab.id !== tabId);
      if (layout.rememberedSplit) {
        const saved = layout.rememberedSplit;
        layout.rememberedSplit = { rightTabIds: saved.rightTabIds.filter(id => id !== tabId),
          leftSelectedTabId: saved.leftSelectedTabId === tabId ? null : saved.leftSelectedTabId,
          rightSelectedTabId: saved.rightSelectedTabId === tabId ? null : saved.rightSelectedTabId };
      }
      if (layout.panes.length === 2 && pane.id === "right" && pane.tabIds.length === 0) mergePanes(layout);
    }),
    setRatio: (scope, ratio) => edit(scope, layout => {
      // The shell constrains physical minimum widths; the model stores a valid proportion.
      if (Number.isFinite(ratio) && ratio > 0 && ratio < 1) layout.ratio = ratio;
    }),
    updateView: (scope, tabId, partialView) => {
      const view = sanitizeContentView(partialView);
      if (view === null) throw new Error("Invalid project content view");
      edit(scope, layout => {
        layout.tabs = layout.tabs.map(tab => tab.id === tabId ? { ...tab, view: { ...tab.view, ...view } } : tab);
      });
    },
    updateTitle: (scope, tabId, title) => edit(scope, layout => {
      layout.tabs = layout.tabs.map(tab => tab.id === tabId ? { ...tab, object: { ...tab.object, title } } : tab);
    }),
    clearWorkspace: workspaceId => set(state => ({
      layouts: Object.fromEntries(Object.entries(state.layouts).filter(([key]) => {
        const owner = contentLayoutWorkspaceId(key);
        return owner !== null && owner !== workspaceId;
      })),
    })),
  };
}, {
  name: "project-mind-project-content-layouts", version: 1,
  storage: createJSONStorage(() => window.localStorage),
  partialize: state => ({ layouts: state.layouts }),
  merge: (persisted, current) => ({
    ...current,
    layouts: sanitizeContentLayouts(typeof persisted === "object" && persisted !== null && "layouts" in persisted ? persisted.layouts : undefined),
  }),
}));
