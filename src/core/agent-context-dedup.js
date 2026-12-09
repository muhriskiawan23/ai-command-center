// Reuse exact upstream text within one prompt, not across users/tasks/calls.
// No semantic compression: preserve every distinct finding, role label and order.
const encoder = new TextEncoder();
export function formatAgentFindings(sections, enabled = false) {
  const first = new Map();
  return sections.flatMap(([label, content], index) => {
    let value = content;
    if (enabled && typeof content === 'string') {
      const earlier = first.get(content);
      if (earlier !== undefined) {
        // Fixed server-owned labels only. Refer to the earlier full text, while
        // explicitly retaining the attribution of this identical finding.
        const reference = `[Identical text to ${earlier}; use that full text for this section too.]`;
        if (encoder.encode(reference).length < encoder.encode(content).length) value = reference;
      } else first.set(content, label);
    }
    return [...(index ? [''] : []), label, value];
  });
}
