// Incremental parser of `claude -p --output-format stream-json --verbose --include-partial-messages`.
// NDJSON lines: system/init, stream_event (content_block_start / content_block_delta text_delta /
// content_block_stop, message_start…), assistant (complete message), user (tool results), result.
// Only conversational text is surfaced: text deltas grow the visible answer; tool calls are reported by
// name (no inputs/outputs: they may hold private data). Text blocks of one turn are joined with a blank
// line — exactly what was streamed — so the stored answer equals the concatenation of the deltas.
// One narrow exception: for mcp__web__send_message only, the recipient id (to_id) is extracted once its
// input finishes streaming, so the UI can show who a "typing" agent is writing to — everything else about
// every tool call (commands, file contents, other arguments) is still never captured.
const INPUT_CAPTURE = new Set(['mcp__web__send_message']);
export const CLAUDE_TOOL_LABELS = {
  Read: 'Читает файл', Glob: 'Ищет файлы', Grep: 'Ищет в коде', LS: 'Смотрит папку', Write: 'Пишет файл', Edit: 'Правит файл',
  MultiEdit: 'Правит файл', NotebookEdit: 'Правит блокнот', Bash: 'Выполняет команду', WebFetch: 'Изучает страницу',
  WebSearch: 'Ищет в интернете', TodoWrite: 'Планирует шаги', mcp__web__send_message: 'Пишет агенту', mcp__web__room_post: 'Пишет в комнату', mcp__web__list_agents: 'Смотрит список агентов',
};
export const toolLabel = name => CLAUDE_TOOL_LABELS[name] || (String(name).startsWith('mcp__') ? 'Работает с инструментом' : 'Работает');

export function createClaudeStream({ onDelta = () => {}, onTool = () => {}, onToolInput = () => {}, onResult = () => {} } = {}) {
  let buffer = '', text = '', pendingSeparator = '', partial = false, result = null, lines = 0, malformed = 0;
  let capturing = null;   // { index, name, json } while a whitelisted tool_use block's input streams in
  function append(delta) {
    if (!delta) return;
    if (pendingSeparator) { text += pendingSeparator; onDelta(pendingSeparator); pendingSeparator = ''; }
    text += delta; onDelta(delta);
  }
  function startText() { if (text) pendingSeparator = '\n\n'; }
  function finishCapture() {
    if (!capturing) return;
    const { name, json } = capturing; capturing = null;
    try { const input = JSON.parse(json); if (input && typeof input === 'object') onToolInput(name, input); } catch { /* ignore partial/invalid json */ }
  }
  function handle(event) {
    if (event?.type === 'stream_event') {
      partial = true;
      const e = event.event || {};
      if (e.type === 'content_block_start' && e.content_block?.type === 'text') startText();
      else if (e.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
        const name = String(e.content_block.name || '');
        onTool(name);
        capturing = INPUT_CAPTURE.has(name) ? { index: e.index, name, json: '' } : null;
      }
      else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && typeof e.delta.text === 'string') append(e.delta.text);
      else if (e.type === 'content_block_delta' && e.delta?.type === 'input_json_delta' && capturing && e.index === capturing.index && typeof e.delta.partial_json === 'string') capturing.json += e.delta.partial_json;
      else if (e.type === 'content_block_stop' && capturing && e.index === capturing.index) finishCapture();
    } else if (event?.type === 'assistant' && !partial) {
      // Without partial messages (older CLI or flag ignored): whole blocks, still in order.
      for (const block of event.message?.content || []) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text) { startText(); append(block.text); }
        else if (block?.type === 'tool_use') {
          const name = String(block.name || '');
          onTool(name);
          if (INPUT_CAPTURE.has(name) && block.input && typeof block.input === 'object') onToolInput(name, block.input);
        }
      }
    } else if (event?.type === 'result' || (event && event.type === undefined && typeof event.result === 'string' && 'is_error' in event)) { result = event; onResult(event); }   // json-style final object too
  }
  function line(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    lines++;
    let event; try { event = JSON.parse(trimmed); } catch { malformed++; return; }
    handle(event);
  }
  return {
    push(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, index)); buffer = buffer.slice(index + 1); }
      if (buffer.length > 8 * 1024 * 1024) buffer = buffer.slice(-8 * 1024 * 1024);   // never grow without bound
    },
    // Persistent process (stream-json input): the next answer starts from a clean state.
    reset() { text = ''; pendingSeparator = ''; result = null; },
    end() { if (buffer) { line(buffer); buffer = ''; } },
    get text() { return text; },
    get result() { return result; },
    get stats() { return { lines, malformed, partial }; },
  };
}
