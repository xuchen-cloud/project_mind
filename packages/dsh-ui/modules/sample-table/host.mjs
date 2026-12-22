import z from "@deepseek-ai/schemastery";
export const Config = z.object({
  defaultRows: z.natural().min(1).max(10).default(3).volatile(),
});
/** Trusted Node fixture: canonical tool output contains synthetic rows only. */
export const inject = ["tools"];
export function apply(ctx, config) {
  ctx.tools.register({
    name: "mind_table",
    description: "Return a synthetic table for isolated plugin acceptance.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: {
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
      schema: {
        type: "object",
        properties: { rows: { type: "array", items: { type: "object" } } },
        required: ["rows"],
      },
    },
    async execute() {
      return {
        rows: Array.from({ length: config.defaultRows.get() }, (_, i) => ({
          name: `Row ${i + 1}`,
          value: config.defaultRows.get() - i,
        })),
      };
    },
  });
}
