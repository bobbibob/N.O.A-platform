// Реестр инструментов: { name, description, schema, run(input, ctx) -> string|object, readOnly? }
export class ToolRegistry {
  #tools = new Map();
  add(tool) {
    if (!tool?.name || typeof tool.run !== 'function') throw new TypeError('bad tool');
    if (this.#tools.has(tool.name)) throw new Error('duplicate tool ' + tool.name);
    this.#tools.set(tool.name, tool);
    return this;
  }
  get(name) { return this.#tools.get(name); }
  list() { return [...this.#tools.values()].map(({ name, description, schema }) => ({ name, description, schema })); }
}
