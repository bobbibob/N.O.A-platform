// Внутренний цикл: OpenAI-совместимый /chat/completions со стримингом (OpenRouter, free OpenCode, custom endpoint).
// Конвертирует внутренние сообщения (blocks text/tool_use/tool_result) в формат OpenAI и обратно в ProviderEvent.
export function toOpenAIMessages(system, messages) {
  const out = system ? [{ role: 'system', content: system }] : [];
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'assistant') {
      const text = m.content.filter(b => b.type === 'text').map(b => b.text).join('');
      const calls = m.content.filter(b => b.type === 'tool_use' || b.type === 'tool_call');
      out.push({ role: 'assistant', content: text || null, ...(calls.length && { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) }) });
    } else {
      for (const b of m.content) {
        if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.id, content: String(b.output) });
        else if (b.type === 'text') out.push({ role: 'user', content: b.text });
      }
    }
  }
  return out;
}

export function openaiCompatProvider({ baseUrl, apiKey, model, name = 'openai-compat', headers = {}, fetchImpl = fetch } = {}) {
  return {
    name,
    async *stream({ system, messages, tools = [], signal, model: m }) {
      const body = { model: m ?? model, stream: true, stream_options: { include_usage: true }, messages: toOpenAIMessages(system, messages),
        ...(tools.length && { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema ?? { type: 'object' } } })) }) };
      const res = await fetchImpl(baseUrl.replace(/\/$/, '') + '/chat/completions', { method: 'POST', signal,
        headers: { 'content-type': 'application/json', ...(apiKey && { authorization: 'Bearer ' + apiKey }), ...headers }, body: JSON.stringify(body) });
      if (!res.ok) { yield { type: 'text', text: `[provider error ${res.status}: ${(await res.text()).slice(0, 300)}]` }; yield { type: 'stop', reason: 'error' }; return; }
      const pending = new Map(); // index -> {id,name,args}
      let finish = null, buf = '';
      const dec = new TextDecoder();
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (j.usage) yield { type: 'usage', inputTokens: j.usage.prompt_tokens ?? 0, outputTokens: j.usage.completion_tokens ?? 0 };
          const ch = j.choices?.[0]; if (!ch) continue;
          if (ch.delta?.content) yield { type: 'text', text: ch.delta.content };
          for (const tc of ch.delta?.tool_calls ?? []) {
            const p = pending.get(tc.index) ?? { id: '', name: '', args: '' };
            if (tc.id) p.id = tc.id; if (tc.function?.name) p.name += tc.function.name; if (tc.function?.arguments) p.args += tc.function.arguments;
            pending.set(tc.index, p);
          }
          if (ch.finish_reason) finish = ch.finish_reason;
        }
      }
      for (const p of [...pending.values()]) {
        let input = {}; try { input = p.args ? JSON.parse(p.args) : {}; } catch { input = { _raw: p.args }; }
        yield { type: 'tool_call', id: p.id, name: p.name, input };
      }
      yield { type: 'stop', reason: pending.size ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn' };
    },
  };
}
