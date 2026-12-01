import { readFileSync } from "node:fs";

type Tool = {
  name: string;
  label: string;
  description: string;
  parameters: object;
  execute(): Promise<{ content: { type: "text"; text: string }[]; details: object }>;
};
export default function inputTool(pi: { registerTool(tool: Tool): void }) {
  pi.registerTool({
    name: "requirements_input",
    label: "需求资料",
    description: "Read the single requirements classification input.",
    parameters: { [Symbol.for("TypeBox.Kind")]: "Object", type: "object", properties: {}, additionalProperties: false },
    async execute() {
      return { content: [{ type: "text", text: readFileSync("input.json", "utf8") }], details: {} };
    },
  });
}
