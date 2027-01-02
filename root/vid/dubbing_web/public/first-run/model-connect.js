// Шаг мастера «Подключить модель»: Ollama на этом сервере, OpenRouter (:free), Groq или свой адрес. Мастер проверяет ответ модели (netsetup-model.mjs).
(()=>{const f=$('llm-form');if(!f)return;
const HELP={
 ollama:'Бесплатно и без регистрации. Ollama ставится одной командой на сервере: curl -fsSL https://ollama.com/install.sh | sh (или установщик платформы с флагом --local-model). Маленькая модель qwen2.5:1.5b — около 1 ГБ, работает на процессоре: отвечает медленнее и проще облачных моделей.',
 openrouter:'Ключ — на openrouter.ai/keys (регистрация бесплатная). В списке моделей показываются только бесплатные, с окончанием :free.',
 groq:'Ключ — на console.groq.com/keys (бесплатный тариф с лимитами).',
 custom:'Любой OpenAI-совместимый API: свой сервер, vLLM, LM Studio или платный провайдер. Адрес обычно оканчивается на /v1.'};
const preset=$('llm-preset'),model=$('llm-model'),list=$('llm-models'),pull=$('llm-pull');
const data=()=>Object.fromEntries(new FormData(f));
const say=v=>message('llm-msg',v);
const fill=ids=>list.replaceChildren(...ids.map(id=>new Option(id,id)));
async function local(){try{const s=await api('/api/setup/llm/local');if(preset.value!=='ollama')return s;
 if(!s.running){$('llm-state').textContent='Ollama на этом сервере не найдена — установите её командой ниже или выберите другой способ.';pull.hidden=true;return s}
 fill(s.models);if(!model.value)model.value=s.models[0]||s.suggest;
 $('llm-state').textContent=s.models.length?'Ollama работает. Скачано моделей: '+s.models.length+'.':'Ollama работает, но моделей пока нет — скачайте маленькую модель кнопкой ниже.';
 pull.hidden=s.models.includes(model.value);return s}catch(e){$('llm-state').textContent='Не удалось проверить Ollama';return null}}
function mode(){const p=preset.value;$('llm-url-row').hidden=p!=='custom';$('llm-key-row').hidden=p==='ollama';$('llm-help').textContent=HELP[p];
 model.placeholder=p==='ollama'?'qwen2.5:1.5b':p==='openrouter'?'например meta-llama/llama-3.3-70b-instruct:free':p==='groq'?'например llama-3.1-8b-instant':'model-id';
 model.value='';fill([]);pull.hidden=true;$('llm-state').textContent='';say('');if(p==='ollama')local()}
preset.onchange=mode;
model.oninput=()=>{if(preset.value==='ollama')pull.hidden=[...list.options].some(o=>o.value===model.value)};
$('llm-list').onclick=async()=>{try{say('Запрашиваем список моделей…');const r=await api('/api/setup/llm/models','POST',data());fill(r.ids);if(!model.value&&r.ids.length)model.value=r.ids[0];
 say(r.ids.length?'Моделей: '+r.ids.length+'. Выберите в поле «Модель».':preset.value==='ollama'?'В Ollama пока нет моделей — нажмите «Скачать модель».':'Подходящих моделей не найдено.');if(preset.value==='ollama')pull.hidden=r.ids.includes(model.value)}catch(e){say(e)}};
pull.onclick=async()=>{pull.disabled=true;try{say('Скачиваем '+(model.value||'модель')+' в Ollama… Это 1–10 минут, страницу не закрывайте.');const r=await api('/api/setup/llm/pull','POST',{model:model.value});model.value=r.model;say('Модель '+r.model+' скачана. Теперь нажмите «Проверить и подключить».');await local()}catch(e){say(e)}finally{pull.disabled=false}};
f.onsubmit=async e=>{e.preventDefault();const b=$('llm-test');b.disabled=true;try{say('Отправляем модели проверочный вопрос… Локальная модель при первом запросе загружается в память — на слабом компьютере до 10 минут, страницу не закрывайте.');const r=await api('/api/setup/llm/test','POST',data());
 f.elements.namedItem('apiKey').value='';$('llm-state').textContent='Подключена: '+r.id;
 say('✓ Модель ответила за '+Math.max(1,Math.round(r.ms/1000))+' с: «'+r.reply+'». Она стала основной для агентов этой сети.'+(r.opencode==='ok'?'':' Служба OpenCode не перезапустилась — выполните на сервере: opencode service restart'))}catch(e){say(e)}finally{b.disabled=false}};
mode();})();
