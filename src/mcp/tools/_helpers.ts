export function textResult(text: string): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text" as const, text }] };
}

export function jsonResult(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return textResult(JSON.stringify(value, null, 2));
}

export function errorResult(message: string): { content: Array<{ type: "text"; text: string }>; isError: true } {
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true as const };
}
