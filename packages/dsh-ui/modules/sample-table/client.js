/* Official DSH client artifact registration, not a Mind-specific plugin format. */
window.__ModuleLoader__.load({
  id: "mind-dsh-trusted-table",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    return {
      inject: ["slots", "mindTableActions"],
      apply(ctx, config) {
        const style = document.createElement("style");
        style.dataset.mindTable = "";
        style.textContent =
          ".mind-table{color:var(--color-text-primary);font-size:var(--text-ui)}.mind-table button:focus-visible{outline:solid var(--color-accent)}";
        document.head.append(style);
        ctx.effect(() => () => style.remove());
        function Card() {
          const [ascending, setAscending] = React.useState(false);
          const [rows, setRows] = React.useState([]);
          const defaultRows = React.useSyncExternalStore(
            config.defaultRows.subscribe,
            config.defaultRows.getSnapshot,
          );
          return h(
            "section",
            { className: "mind-table" },
            h(
              "button",
              {
                onClick: () =>
                  ctx.mindTableActions
                    .query()
                    .then(ctx.mindTableActions.guard(setRows)),
              },
              "Run table",
            ),
            h(
              "button",
              {
                onClick: () =>
                  ctx.mindTableActions.insert("Show the synthetic table"),
              },
              "Insert table query",
            ),
            h(
              "button",
              {
                onClick: () =>
                  ctx.mindTableActions.openPage({ page: "table-results" }),
              },
              "Open table results",
            ),
            h(
              "button",
              { onClick: () => ctx.mindTableActions.configure(5) },
              "Set five rows",
            ),
            h(
              "label",
              null,
              "Default rows",
              h("input", {
                type: "number",
                value: defaultRows,
                onChange: (e) =>
                  ctx.mindTableActions.configure(Number(e.target.value)),
              }),
            ),
            h(
              "table",
              null,
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  h("th", { scope: "col" }, "Name"),
                  h(
                    "th",
                    { scope: "col" },
                    h(
                      "button",
                      { onClick: () => setAscending(!ascending) },
                      "Sort value",
                    ),
                  ),
                ),
              ),
              h(
                "tbody",
                null,
                [...rows]
                  .sort((a, b) =>
                    ascending ? a.value - b.value : b.value - a.value,
                  )
                  .map((row) =>
                    h(
                      "tr",
                      { key: row.name },
                      h("td", null, row.name),
                      h("td", null, row.value),
                    ),
                  ),
              ),
            ),
          );
        }
        ctx.slots.register(
          { name: "mind.table", id: "mind-isolated-table" },
          Card,
        );
      },
    };
  },
});
