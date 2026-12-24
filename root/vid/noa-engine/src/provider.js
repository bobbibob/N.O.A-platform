// Контракт провайдера NOA Engine.
// provider.stream({ system, messages, tools, signal, model }) -> AsyncIterable<ProviderEvent>
// ProviderEvent:
//   { type:'text', text }                          — дельта текста
//   { type:'tool_call', id, name, input }          — полный вызов инструмента (может быть несколько за ход)
//   { type:'usage', inputTokens, outputTokens, costUsd? }
//   { type:'stop', reason:'end_turn'|'tool_use'|'max_tokens'|'error', error? }
// messages: [{ role:'user'|'assistant', content: string | Block[] }]
//   Block: {type:'text',text} | {type:'tool_call',id,name,input} | {type:'tool_result',id,output,isError?}
export function assertProvider(p) {
  if (!p || typeof p.stream !== 'function' || typeof p.name !== 'string')
    throw new TypeError('provider must have name:string and stream():AsyncIterable');
  return p;
}
