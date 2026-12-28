// Preserve depth-first ordering without rescanning the document for each child.
export function subtree(objects, roots) {
  const result = new Set();
  if (!roots.length) return result;
  const children = new Map();
  for (const [id, { parent }] of Object.entries(objects)) {
    if (parent == null) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
  }
  const stack = [...roots].reverse();
  while (stack.length) {
    const id = stack.pop();
    if (result.has(id)) continue;
    result.add(id);
    const kids = children.get(id);
    if (kids) for (let i = kids.length - 1; i >= 0; --i) stack.push(kids[i]);
  }
  return result;
}
